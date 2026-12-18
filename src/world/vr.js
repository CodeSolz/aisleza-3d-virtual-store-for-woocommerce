/**
 * Aisleza — walking the store in a VR headset (WebXR immersive-vr).
 *
 * Works in the headset's own browser (Meta Quest, Apple Vision Pro, Android XR, Pico): no app.
 * An "Enter VR" button shows only where the browser offers immersive VR. In the headset:
 * - point and pull the trigger (or pinch) at the floor to jump there; the left stick walks, the
 *   right stick turns in steps (smooth turning makes many people unwell);
 * - point at a product to see its name and price, select it for a panel with "Add to trolley";
 * - select the checkout counter, or empty space, for the menu: checkout or leave VR.
 * Checkout itself (and products with options to choose) happen outside VR, on the normal page.
 *
 * The page's web dialogs can't show inside the headset, so every panel here is drawn on a canvas
 * and shown as a flat object in the store. Add-ons can tell when VR starts or ends: world.inVr(),
 * world.onVr( fn ) and the window event 'aisleza:vr' { detail: { active } }.
 */
import {
	BackSide,
	BufferGeometry,
	CanvasTexture,
	CircleGeometry,
	Float32BufferAttribute,
	Line,
	LineBasicMaterial,
	Mesh,
	MeshBasicMaterial,
	Object3D,
	PlaneGeometry,
	RingGeometry,
	SRGBColorSpace,
	Vector3,
	BoxGeometry,
	MeshStandardMaterial,
	Raycaster
} from 'three';

const FONT = '"Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif';
const INK = '#1b2440';
const MUTED = '#5b6478';
const SNAP = Math.PI / 6; // 30° a step.
const DEAD = 0.25; // Thumbstick dead zone.
const REACH = 14; // How far the pointer reaches (m).
const FADE = 0.25; // To dark, and back, when the store changes (s).

const EN = {
	enterVr: 'Enter VR',
	vrAdd: 'Add to trolley',
	vrAdding: 'Adding…',
	vrAdded: 'Added to your trolley',
	vrKeepShopping: 'Keep shopping',
	vrCheckout: 'Checkout',
	vrExit: 'Exit VR',
	vrClose: 'Close',
	vrChoose: 'Choose options',
	vrChooseNote: 'Choosing options takes you out of VR.',
	vrOut: 'Out of stock',
	vrEmpty: 'Your trolley is empty.',
	/* translators: %d: number of items */
	vrTrolley: 'Items in your trolley: %d',
	vrNotAdded: 'This could not be added. Try again, or check your trolley after VR.',
	vrStart: 'Start shopping',
	vrHelpTitle: 'Welcome to the store',
	vrHelp: [
		'Point at the floor and pull the trigger (or pinch) to go there.',
		'Left stick: walk. Right stick: turn.',
		'Point at a product to see it, select it to add it.',
		'Select empty space or the checkout for the menu.'
	]
};

function text( t, key ) {
	return t && t[ key ] ? t[ key ] : EN[ key ];
}

/** Ink or white, whichever reads better on a colour. */
function inkOn( hex ) {
	const m = /^#?([0-9a-f]{6})$/i.exec( hex || '' );
	if ( ! m ) {
		return '#ffffff';
	}
	const n = parseInt( m[ 1 ], 16 );
	const l = ( 0.299 * ( n >> 16 ) + 0.587 * ( ( n >> 8 ) & 255 ) + 0.114 * ( n & 255 ) ) / 255;
	return l > 0.6 ? INK : '#ffffff';
}

function roundRect( ctx, x, y, w, h, r ) {
	ctx.beginPath();
	ctx.moveTo( x + r, y );
	ctx.arcTo( x + w, y, x + w, y + h, r );
	ctx.arcTo( x + w, y + h, x, y + h, r );
	ctx.arcTo( x, y + h, x, y, r );
	ctx.arcTo( x, y, x + w, y, r );
	ctx.closePath();
}

/** Words wrapped to lines of at most width px; at most max lines (the last one ends with …). */
function wrap( ctx, str, width, max ) {
	const words = String( str || '' ).split( /\s+/ ).filter( Boolean );
	const lines = [];
	let line = '';
	words.forEach( ( w ) => {
		const next = line ? line + ' ' + w : w;
		if ( ctx.measureText( next ).width > width && line ) {
			lines.push( line );
			line = w;
		} else {
			line = next;
		}
	} );
	if ( line ) {
		lines.push( line );
	}
	if ( lines.length > max ) {
		lines.length = max;
		let last = lines[ max - 1 ];
		while ( last && ctx.measureText( last + '…' ).width > width ) {
			last = last.slice( 0, -1 );
		}
		lines[ max - 1 ] = last + '…';
	}
	return lines;
}

/**
 * A flat panel in the store: a picture, a title, a price, notes and a row of buttons, drawn on a
 * canvas. press( uv ) runs the button at that point; hover( uv ) lights it up.
 */
class Panel {
	constructor( accent, w, h, metres ) {
		this.accent = accent || '#2fd6a3';
		this.canvas = document.createElement( 'canvas' );
		this.canvas.width = w;
		this.canvas.height = h;
		this.texture = new CanvasTexture( this.canvas );
		this.texture.colorSpace = SRGBColorSpace;
		this.texture.anisotropy = 4;
		// Always drawn over the store (a shelf never cuts into it), opaque except its rounded corners.
		const mat = new MeshBasicMaterial( { map: this.texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false } );
		this.baseH = h;
		this.mesh = new Mesh( new PlaneGeometry( metres, metres * h / w ), mat );
		this.mesh.renderOrder = 10;
		this.mesh.userData.vrPanel = this;
		this.mesh.visible = false;
		this.buttons = [];
		this.hot = -1;
		this.spec = null;
	}

	show( spec ) {
		this.spec = spec;
		this.hot = -1;
		this.draw();
		this.mesh.visible = true;
	}

	hide() {
		this.mesh.visible = false;
		this.spec = null;
	}

	/**
	 * Draw the panel; its height follows what it holds (the picture, the text, the buttons). The first
	 * pass measures at the full height, a second one draws at the height needed.
	 */
	draw() {
		const need = this.paint( this.baseH );
		if ( need !== this.canvas.height ) {
			this.canvas.height = need;
			this.texture.dispose(); // A new size needs a new texture on the graphics chip.
			this.paint( need );
			this.mesh.scale.y = need / this.baseH;
		}
		this.texture.needsUpdate = true;
	}

	paint( H ) {
		const s = this.spec || {};
		const c = this.canvas;
		const ctx = c.getContext( '2d' );
		const W = c.width;
		if ( c.height !== H ) {
			c.height = H;
		}
		ctx.clearRect( 0, 0, W, H );
		ctx.fillStyle = '#ffffff';
		roundRect( ctx, 0, 0, W, H, 36 );
		ctx.fill();
		ctx.fillStyle = this.accent;
		ctx.fillRect( 36, 0, W - 72, 8 );
		const pad = 40;
		let x = pad;
		let bottom = pad;
		if ( s.image ) {
			const side = 340;
			bottom = pad + side;
			ctx.save();
			roundRect( ctx, pad, pad, side, side, 20 );
			ctx.clip();
			ctx.fillStyle = '#f2f3f6';
			ctx.fillRect( pad, pad, side, side );
			const img = s.image;
			const k = Math.min( side / img.width, side / img.height );
			ctx.drawImage( img, pad + ( side - img.width * k ) / 2, pad + ( side - img.height * k ) / 2, img.width * k, img.height * k );
			ctx.restore();
			x = pad + side + 36;
		}
		const tw = W - x - pad;
		let y = pad + 6;
		ctx.textBaseline = 'top';
		ctx.textAlign = 'left';
		if ( s.title ) {
			ctx.fillStyle = INK;
			ctx.font = '700 46px ' + FONT;
			wrap( ctx, s.title, tw, s.image ? 3 : 2 ).forEach( ( l ) => {
				ctx.fillText( l, x, y );
				y += 56;
			} );
			y += 10;
		}
		if ( s.price ) {
			ctx.font = '700 44px ' + FONT;
			ctx.fillStyle = INK;
			ctx.fillText( s.price, x, y );
			if ( s.was ) {
				const pw = ctx.measureText( s.price ).width;
				ctx.font = '400 34px ' + FONT;
				ctx.fillStyle = MUTED;
				ctx.fillText( s.was, x + pw + 20, y + 8 );
				const ww = ctx.measureText( s.was ).width;
				ctx.fillRect( x + pw + 20, y + 26, ww, 3 );
			}
			y += 64;
		}
		( s.lines || [] ).forEach( ( line ) => {
			ctx.font = ( line.strong ? '600 ' : '400 ' ) + '34px ' + FONT;
			ctx.fillStyle = line.tone === 'ok' ? '#0f7a55' : ( line.tone === 'bad' ? '#b42318' : MUTED );
			wrap( ctx, line.text, tw, line.max || 3 ).forEach( ( l ) => {
				ctx.fillText( l, x, y );
				y += 44;
			} );
			y += 6;
		} );
		// Buttons along the bottom, equal widths, perRow to a row (all in one row by default).
		const list = s.buttons || [];
		const bh = 104;
		const gap = 22;
		const per = Math.max( 1, Math.min( list.length, s.perRow || list.length ) );
		const rows = Math.ceil( list.length / per );
		const need = Math.max( y, bottom ) + 30 + ( list.length ? rows * bh + ( rows - 1 ) * gap + pad : pad - 20 );
		this.buttons = [];
		if ( list.length ) {
			const bw = ( W - pad * 2 - gap * ( per - 1 ) ) / per;
			list.forEach( ( b, i ) => {
				const row = Math.floor( i / per );
				const bx = pad + ( i % per ) * ( bw + gap );
				const by = H - pad - bh - ( rows - 1 - row ) * ( bh + gap );
				const primary = 'primary' === b.kind;
				const hot = i === this.hot && ! b.disabled;
				ctx.globalAlpha = b.disabled ? 0.5 : 1;
				ctx.fillStyle = primary ? this.accent : ( hot ? '#e6e9f0' : '#f2f3f6' );
				roundRect( ctx, bx, by, bw, bh, bh / 2 );
				ctx.fill();
				if ( hot ) {
					ctx.lineWidth = 6;
					ctx.strokeStyle = primary ? INK : this.accent;
					ctx.stroke();
				}
				ctx.fillStyle = primary ? inkOn( this.accent ) : INK;
				ctx.font = '700 38px ' + FONT;
				ctx.textAlign = 'center';
				ctx.textBaseline = 'middle';
				ctx.fillText( wrap( ctx, b.label, bw - 30, 1 )[ 0 ] || '', bx + bw / 2, by + bh / 2 + 2 );
				ctx.textAlign = 'left';
				ctx.textBaseline = 'top';
				ctx.globalAlpha = 1;
				this.buttons.push( { x: bx, y: by, w: bw, h: bh, b } );
			} );
		}
		return Math.round( need );
	}

	at( uv ) {
		if ( ! uv ) {
			return -1;
		}
		const px = uv.x * this.canvas.width;
		const py = ( 1 - uv.y ) * this.canvas.height;
		return this.buttons.findIndex( ( r ) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h );
	}

	hover( uv ) {
		const i = this.at( uv );
		if ( i !== this.hot ) {
			this.hot = i;
			this.draw();
		}
	}

	press( uv ) {
		const i = this.at( uv );
		const r = i >= 0 ? this.buttons[ i ] : null;
		if ( r && ! r.b.disabled && typeof r.b.on === 'function' ) {
			r.b.on();
			return true;
		}
		return false;
	}

	dispose() {
		this.mesh.geometry.dispose();
		this.mesh.material.dispose();
		this.texture.dispose();
	}
}

/** A product's picture (Store API images), loaded once for the panels. */
const pictures = new Map();
function picture( product ) {
	const im = product && product.images && product.images[ 0 ];
	const url = im && ( im.thumbnail || im.src );
	if ( ! url ) {
		return Promise.resolve( null );
	}
	if ( ! pictures.has( url ) ) {
		pictures.set( url, new Promise( ( resolve ) => {
			const img = new Image();
			img.crossOrigin = 'anonymous';
			img.decoding = 'async';
			img.onload = () => resolve( img );
			img.onerror = () => resolve( null );
			img.src = url;
		} ) );
	}
	return pictures.get( url );
}

export class Vr {
	/**
	 * world: the World (main.js). opts (world.o.vr): { canAdd( id ), add( id ) → Promise,
	 * checkout(), openOutside( id ), count() } from the page; without them the panels still show
	 * products and the menu still leaves VR.
	 */
	constructor( world ) {
		this.w = world;
		this.t = world.t || {};
		this.page = world.o.vr && typeof world.o.vr === 'object' ? world.o.vr : {};
		this.active = false;
		this.session = null;
		this.listeners = [];
		this.items = []; // Add-ons' VR menu entries (addMenuItem).
		this.button = null;
		this.check();
	}

	/** Show "Enter VR" only where the browser offers immersive VR. */
	check() {
		const xr = navigator.xr;
		if ( false === this.w.o.vr || ! xr || typeof xr.isSessionSupported !== 'function' || ! window.isSecureContext ) {
			return;
		}
		// Phones can offer VR for cardboard viewers; the store is made for headsets with controllers or
		// hands, whose browsers have large windows.
		if ( this.w.coarse && Math.min( window.innerWidth, window.innerHeight ) < 600 ) {
			return;
		}
		xr.isSessionSupported( 'immersive-vr' ).then( ( ok ) => {
			if ( ! ok || this.w.destroyed || this.button ) {
				return;
			}
			const b = document.createElement( 'button' );
			b.type = 'button';
			b.className = 'aisleza-world__vr';
			b.innerHTML = '<svg class="aisleza-world__vr-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3 7.5A2.5 2.5 0 0 1 5.5 5h13A2.5 2.5 0 0 1 21 7.5v7a2.5 2.5 0 0 1-2.5 2.5h-3.2a2 2 0 0 1-1.7-.95l-.9-1.45a.83.83 0 0 0-1.4 0l-.9 1.45a2 2 0 0 1-1.7.95H5.5A2.5 2.5 0 0 1 3 14.5zm4.5 1.75a2 2 0 1 0 0 4 2 2 0 0 0 0-4m9 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4"/></svg>';
			b.appendChild( document.createTextNode( text( this.t, 'enterVr' ) ) );
			b.addEventListener( 'click', () => this.enter() );
			this.w.root.appendChild( b );
			this.button = b;
		}, () => {} );
	}

	/** Start VR. Must run straight from a click (the browser asks for a user gesture). */
	enter() {
		if ( this.active || this.starting || ! navigator.xr ) {
			return Promise.resolve( false );
		}
		this.starting = true;
		const want = { optionalFeatures: [ 'local-floor', 'bounded-floor', 'hand-tracking' ] };
		return navigator.xr.requestSession( 'immersive-vr', want ).then( ( session ) => this.begin( session ) ).then( () => {
			this.starting = false;
			return true;
		}, ( error ) => {
			this.starting = false;
			console.warn( 'Aisleza: VR could not start.', error ); // eslint-disable-line no-console
			return false;
		} );
	}

	async begin( session ) {
		const w = this.w;
		const r = w.renderer;
		// Floor-level tracking where offered (standing height comes from the headset); otherwise eye level.
		let floor = true;
		try {
			await session.requestReferenceSpace( 'local-floor' );
		} catch ( e ) {
			floor = false;
		}
		this.build();
		this.saved = { pos: w.camera.position.clone(), rot: w.camera.rotation.clone(), fov: w.camera.fov };
		this.root.position.set( 0, floor ? 0 : w.rig.eye, 0 );
		w.body.add( this.root );
		this.root.add( w.camera );
		w.camera.position.set( 0, 0, 0 );
		w.camera.rotation.set( 0, 0, 0 );
		w.keys.clear();
		w.stick = null;
		w.drag = null;
		w.auto = null;
		if ( w.warm ) {
			w.scene.remove( w.warm.group );
			w.warm.free();
			w.warm = null;
			w.warmed = true;
		}
		// The trolley is drawn with the store (no add-on HTML layer in a headset).
		if ( w.trolleyOnTop ) {
			w.trolleyOnTop = false;
			w.body.add( w.trolley );
		}
		cancelAnimationFrame( w.raf );
		w.raf = 0;
		r.xr.enabled = true;
		r.xr.setReferenceSpaceType( floor ? 'local-floor' : 'local' );
		r.xr.setFramebufferScaleFactor( w.lite ? 0.8 : 1 );
		this.session = session;
		this.onEnd = () => this.end();
		session.addEventListener( 'end', this.onEnd );
		this.active = true; // From here on, end() puts the page view back.
		try {
			await r.xr.setSession( session );
		} catch ( error ) {
			session.end().catch( () => {} );
			this.end();
			throw error;
		}
		r.xr.setFoveation( 1 );
		this.last = performance.now();
		this.snapped = false;
		r.setAnimationLoop( ( time ) => this.tick( time ) );
		this.notify();
		this.help();
	}

	/** The controllers, pointers, floor marker and panels (made once). */
	build() {
		if ( this.root ) {
			return;
		}
		const w = this.w;
		const r = w.renderer;
		const accent = w.o.accent || '#2fd6a3';
		this.root = new Object3D(); // In the shopper's body: the headset and hands move within it.
		this.ray = new Raycaster();
		this.ray.far = REACH;
		this.hands = [ 0, 1 ].map( ( i ) => {
			const c = r.xr.getController( i );
			c.addEventListener( 'connected', ( e ) => {
				c.userData.source = e.data;
				c.visible = 'gaze' !== e.data.targetRayMode && 'transient-pointer' !== e.data.targetRayMode;
			} );
			c.addEventListener( 'disconnected', () => {
				c.userData.source = null;
			} );
			c.addEventListener( 'select', () => this.select( c ) );
			c.addEventListener( 'squeeze', () => this.menu() );
			const g = new BufferGeometry();
			g.setAttribute( 'position', new Float32BufferAttribute( [ 0, 0, 0, 0, 0, -1 ], 3 ) );
			const line = new Line( g, new LineBasicMaterial( { color: 0xffffff, transparent: true, opacity: 0.75, depthTest: false, toneMapped: false, fog: false } ) );
			line.renderOrder = 20; // Over the panels.
			line.scale.z = 2;
			c.add( line );
			c.userData.line = line;
			this.root.add( c );
			const grip = r.xr.getControllerGrip( i );
			const handle = new Mesh( new BoxGeometry( 0.035, 0.035, 0.12 ), new MeshStandardMaterial( { color: 0x2a3040, roughness: 0.5, depthTest: false } ) );
			handle.renderOrder = 20; // A hand in front of a panel stays in front of it.
			handle.position.z = 0.02;
			grip.add( handle );
			this.root.add( grip );
			return c;
		} );
		// Where a select on the floor would take the shopper.
		this.marker = new Object3D();
		const ring = new Mesh( new RingGeometry( 0.2, 0.26, 40 ), new MeshBasicMaterial( { color: accent, toneMapped: false, fog: false, transparent: true, opacity: 0.9 } ) );
		const dot = new Mesh( new CircleGeometry( 0.06, 24 ), new MeshBasicMaterial( { color: 0xffffff, toneMapped: false, fog: false } ) );
		[ ring, dot ].forEach( ( m ) => {
			m.rotation.x = -Math.PI / 2;
			m.position.y = 0.012;
			this.marker.add( m );
		} );
		this.marker.visible = false;
		w.scene.add( this.marker );
		this.panel = new Panel( accent, 1024, 640, 0.8 );
		this.tag = new Panel( accent, 540, 160, 0.36 ); // Narrow canvas: the same lettering reads larger.
		this.tag.mesh.renderOrder = 11;
		w.scene.add( this.panel.mesh, this.tag.mesh );
		// Dark all around the head while the store changes (fade). Panels and pointers show over it.
		this.dark = new Mesh( new BoxGeometry( 4, 4, 4 ), new MeshBasicMaterial( { color: 0x0b0e14, side: BackSide, transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false, fog: false } ) );
		this.dark.renderOrder = 9;
		this.dark.frustumCulled = false;
		this.dark.visible = false;
		w.camera.add( this.dark );
	}

	/** To dark (1) or back to the store (0). Resolves when it is there, or when VR ends meanwhile. */
	fade( to ) {
		this.faded();
		if ( ! this.active || this.dark.material.opacity === to ) {
			return Promise.resolve();
		}
		return new Promise( ( resolve ) => {
			this.fading = { to, resolve, hold: to ? 0 : 2 }; // A new store's first pictures, the slow ones, stay dark.
		} );
	}

	/** The fade is over. */
	faded() {
		const f = this.fading;
		this.fading = null;
		if ( f ) {
			f.resolve();
		}
	}

	shade( dt ) {
		const f = this.fading;
		if ( ! f || f.hold-- > 0 ) {
			return;
		}
		const m = this.dark.material;
		m.opacity = f.to > m.opacity ? Math.min( f.to, m.opacity + dt / FADE ) : Math.max( f.to, m.opacity - dt / FADE );
		this.dark.visible = m.opacity > 0;
		if ( m.opacity === f.to ) {
			this.faded();
		}
	}

	/** A line to read in the dark while the store changes (replace's how.note). Again once the shopper was moved. */
	note( say ) {
		if ( this.active && say ) {
			this.panel.show( { kind: 'note', title: String( say ).slice( 0, 120 ) } );
			this.place();
		}
	}

	/**
	 * The store changes in place (World.replace): the floor marker and the panels move to this scene (null:
	 * out of the old one). An open panel closes, as what it shows belongs to the store that goes.
	 */
	moveTo( scene ) {
		if ( ! this.root ) {
			return;
		}
		this.panel.hide();
		this.tag.hide();
		this.tagFor = 0;
		this.placeNext = false;
		this.marker.visible = false;
		this.panel.accent = this.tag.accent = this.w.o.accent || this.panel.accent;
		[ this.marker, this.panel.mesh, this.tag.mesh ].forEach( ( o ) => ( scene ? scene.add( o ) : o.removeFromParent() ) );
	}

	/** Leave VR (the menu's Exit VR). Resolves once the page view is back. */
	exit() {
		if ( ! this.session ) {
			return Promise.resolve();
		}
		return this.session.end().catch( () => {} ).then( () => this.end() );
	}

	/** The session ended (Exit VR, the headset's own button, taking it off). */
	end() {
		if ( ! this.active ) {
			return;
		}
		const w = this.w;
		const r = w.renderer;
		this.active = false;
		if ( this.session ) {
			this.session.removeEventListener( 'end', this.onEnd );
		}
		this.session = null;
		r.setAnimationLoop( null );
		r.xr.enabled = false;
		this.panel.hide();
		this.tag.hide();
		this.marker.visible = false;
		this.dark.visible = false;
		this.dark.material.opacity = 0;
		this.faded();
		w.body.add( w.camera );
		this.root.removeFromParent();
		w.camera.position.copy( this.saved.pos );
		w.camera.rotation.copy( this.saved.rot );
		w.camera.fov = this.saved.fov;
		w.camera.position.y = w.rig.eye;
		w.fitRig();
		w.resize();
		w.afterMove( true );
		w.request();
		this.notify();
		const after = this.afterExit;
		this.afterExit = null;
		if ( after ) {
			after();
		}
	}

	notify() {
		const active = this.active;
		this.listeners.slice().forEach( ( fn ) => {
			try {
				fn( active );
			} catch ( error ) {
				console.warn( 'Aisleza: an add-on failed on VR.', error ); // eslint-disable-line no-console
			}
		} );
		try {
			window.dispatchEvent( new window.CustomEvent( 'aisleza:vr', { detail: { active } } ) );
		} catch ( e ) {
			// Old browsers: the listeners above are enough.
		}
		if ( this.button ) {
			this.button.hidden = active;
		}
	}

	/* ------------------------------------------------------------ Frame */

	tick( now ) {
		const w = this.w;
		if ( ! this.active || w.destroyed ) {
			return;
		}
		const dt = Math.min( 0.05, Math.max( 0, ( now - this.last ) / 1000 ) );
		this.last = now;
		this.shade( dt );
		if ( w.replacing ) {
			w.renderer.render( w.waiting || w.scene, w.camera ); // The next store isn't ready: the dark, and a note in it, still following the head.
			return;
		}
		this.sticks( dt );
		w.update( dt );
		w.runTickers( dt, now );
		this.point();
		w.renderer.render( w.scene, w.camera );
		w.frames = ( w.frames || 0 ) + 1;
		// A panel opened before the headset knew where the head is (the welcome panel) goes in front of it now.
		if ( this.placeNext ) {
			this.placeNext = false;
			this.place();
			this.panel.mesh.visible = true;
		}
	}

	/** Left stick walks (the way the head faces), right stick turns in 30° steps. */
	sticks( dt ) {
		const w = this.w;
		let moved = false;
		this.hands.forEach( ( c ) => {
			const src = c.userData.source;
			const pad = src && src.gamepad;
			if ( ! pad || pad.axes.length < 2 ) {
				return;
			}
			const sx = pad.axes.length >= 4 ? pad.axes[ 2 ] : pad.axes[ 0 ];
			const sy = pad.axes.length >= 4 ? pad.axes[ 3 ] : pad.axes[ 1 ];
			if ( 'right' === src.handedness ) {
				if ( ! this.snapped && Math.abs( sx ) > 0.6 ) {
					this.snapped = true;
					if ( w.turnBy( sx > 0 ? -SNAP : SNAP ) ) {
						moved = true;
					}
				} else if ( Math.abs( sx ) < 0.3 ) {
					this.snapped = false;
				}
			} else if ( Math.hypot( sx, sy ) > DEAD ) {
				const head = w.camera.getWorldDirection( new Vector3() );
				const len = Math.hypot( head.x, head.z ) || 1;
				const fx = head.x / len;
				const fz = head.z / len;
				const speed = 2.0 * dt;
				// Forward is the stick pushed away (negative y); right is (−fz, fx).
				const dx = ( fx * -sy + -fz * sx ) * speed;
				const dz = ( fz * -sy + fx * sx ) * speed;
				if ( w.step( dx, dz ) ) {
					moved = true;
					w.trolley.userData.wheels.forEach( ( wh ) => {
						wh.rotation.y += Math.hypot( dx, dz ) / 0.05;
					} );
				}
			}
		} );
		if ( moved ) {
			w.afterMove( false );
		}
	}

	/** What a controller points at: { hit, panel } (the nearest, panels first). */
	aim( c ) {
		this.ray.setFromXRController( c );
		const panels = [ this.panel.mesh, this.tag.mesh ].filter( ( m ) => m.visible );
		const onPanel = panels.length ? this.ray.intersectObjects( panels, false )[ 0 ] : null;
		if ( onPanel && onPanel.object === this.panel.mesh ) {
			return { hit: onPanel, panel: this.panel };
		}
		const hit = this.ray.intersectObjects( this.w.pickTargets(), false )[ 0 ] || null;
		return { hit, panel: null };
	}

	/** Each frame: pointers' length, the floor marker, the product tag and button highlights. */
	point() {
		const w = this.w;
		let floorAt = null;
		let product = null;
		let panelUv = null;
		this.hands.forEach( ( c ) => {
			const src = c.userData.source;
			if ( ! src ) {
				return;
			}
			const { hit, panel } = this.aim( c );
			c.userData.line.scale.z = hit ? Math.max( 0.05, hit.distance ) : 2;
			if ( panel ) {
				panelUv = hit.uv;
				return;
			}
			if ( ! hit ) {
				return;
			}
			const ud = hit.object.userData;
			if ( ud.floor && ! floorAt ) {
				floorAt = hit.point;
			} else if ( ud.productId && ! product ) {
				product = { id: ud.productId, point: hit.point };
			}
		} );
		this.panel.hover( panelUv );
		if ( floorAt && this.spotNear( floorAt.x, floorAt.z ) ) {
			this.marker.position.set( floorAt.x, 0, floorAt.z );
			this.marker.visible = true;
		} else {
			this.marker.visible = false;
		}
		if ( product && ! this.panel.mesh.visible ) {
			this.showTag( product.id, product.point );
		} else if ( this.tag.mesh.visible ) {
			this.tag.hide();
			this.tagFor = 0;
		}
		w.hoverAddonAt( null );
	}

	/** A small tag over the product pointed at: its name and price. */
	showTag( id, point ) {
		const w = this.w;
		const product = w.products.get( id );
		if ( ! product ) {
			return;
		}
		if ( this.tagFor !== id ) {
			this.tagFor = id;
			const info = w.o.describe( product );
			this.tag.show( info.out ? { title: info.name, lines: [ { text: text( this.t, 'vrOut' ), strong: true, tone: 'bad' } ] } : { title: info.name, price: info.price, was: info.was } );
		}
		const head = w.camera.getWorldPosition( new Vector3() );
		const toward = head.clone().sub( point ).setY( 0 ).normalize();
		this.tag.mesh.position.set( point.x + toward.x * 0.12, point.y + 0.18, point.z + toward.z * 0.12 );
		this.tag.mesh.lookAt( head.x, this.tag.mesh.position.y, head.z );
	}

	/** A free spot for the shopper at or near (x, z), facing the way they face now; or null. */
	spotNear( x, z ) {
		const w = this.w;
		const yaw = w.body.rotation.y;
		const tries = [ [ 0, 0 ], [ 0.3, 0 ], [ -0.3, 0 ], [ 0, 0.3 ], [ 0, -0.3 ], [ 0.5, 0.5 ], [ -0.5, 0.5 ], [ 0.5, -0.5 ], [ -0.5, -0.5 ] ];
		for ( const [ dx, dz ] of tries ) {
			if ( ! w.blockedAt( x + dx, z + dz, yaw ) ) {
				return { x: x + dx, z: z + dz };
			}
		}
		return null;
	}

	/** Jump to (x, z), optionally facing yaw. */
	jump( x, z, yaw ) {
		const w = this.w;
		const spot = this.spotNear( x, z );
		if ( ! spot ) {
			return false;
		}
		w.auto = null;
		w.body.position.set( spot.x, 0, spot.z );
		if ( Number.isFinite( yaw ) ) {
			w.body.rotation.y = yaw;
		}
		w.settleTrolley();
		w.pose = Object.assign( {}, w.poseTarget );
		w.placeTrolley();
		w.afterMove( true );
		return true;
	}

	/* ---------------------------------------------------------- Actions */

	select( c ) {
		if ( ! this.active || this.w.replacing ) {
			return;
		}
		const { hit, panel } = this.aim( c );
		if ( panel ) {
			panel.press( hit.uv );
			return;
		}
		const ud = hit ? hit.object.userData : {};
		if ( hit && ud.productId ) {
			this.product( ud.productId );
		} else if ( hit && ud.addonClick ) {
			ud.addonClick();
		} else if ( hit && ud.counter ) {
			const L = this.w.L;
			this.jump( L.laneX, -( L.counterD[ 1 ] + 1.3 ), Math.PI );
			this.menu( true );
		} else if ( hit && ud.floor ) {
			this.panel.hide();
			this.jump( hit.point.x, hit.point.z );
		} else {
			this.menu();
		}
	}

	/** Put the panel in front of the shopper's eyes. */
	place() {
		const w = this.w;
		const head = w.camera.getWorldPosition( new Vector3() );
		const dir = w.camera.getWorldDirection( new Vector3() ).setY( 0 );
		if ( dir.lengthSq() < 1e-4 ) {
			dir.set( -Math.sin( w.body.rotation.y ), 0, -Math.cos( w.body.rotation.y ) );
		}
		dir.normalize();
		const m = this.panel.mesh;
		m.position.set( head.x + dir.x * 0.95, head.y - 0.15, head.z + dir.z * 0.95 );
		m.lookAt( head.x, m.position.y, head.z );
	}

	help() {
		const lines = ( Array.isArray( this.t.vrHelp ) && this.t.vrHelp.length ? this.t.vrHelp : EN.vrHelp ).map( ( l ) => ( { text: l } ) );
		this.panel.show( { title: text( this.t, 'vrHelpTitle' ), lines, buttons: [ { label: text( this.t, 'vrStart' ), kind: 'primary', on: () => this.panel.hide() } ] } );
		this.panel.mesh.visible = false; // Shown after the first frame, in front of the head (tick).
		this.placeNext = true;
	}

	/** The menu: what is in the trolley, checkout, leave VR. atCounter: opened at the checkout. */
	menu( atCounter ) {
		if ( this.w.replacing ) {
			return;
		}
		if ( this.panel.mesh.visible && ! atCounter && 'menu' === ( this.panel.spec && this.panel.spec.kind ) ) {
			this.panel.hide();
			return;
		}
		const n = typeof this.page.count === 'function' ? this.page.count() : this.w.trolley.userData.items.children.length;
		const lines = [ { text: n ? text( this.t, 'vrTrolley' ).replace( '%d', n ) : text( this.t, 'vrEmpty' ), strong: true } ];
		// Add-ons' entries first (addVrMenuItem: the shopping assistant), then checkout and leaving.
		const buttons = this.items.map( ( it ) => ( { label: it.label, on: () => this.run( it.onChoose ) } ) );
		if ( n && typeof this.page.checkout === 'function' ) {
			buttons.push( { label: text( this.t, 'vrCheckout' ), kind: 'primary', on: () => this.checkout() } );
		}
		buttons.push( { label: text( this.t, 'vrExit' ), on: () => this.exit() } );
		buttons.push( { label: text( this.t, 'vrClose' ), on: () => this.panel.hide() } );
		this.panel.show( { kind: 'menu', title: this.w.o.storeName || text( this.t, 'vrCheckout' ), lines, buttons, perRow: 3 } );
		this.place();
	}

	/** Run an add-on's function; one that throws never stops VR. */
	run( fn ) {
		try {
			fn();
		} catch ( error ) {
			console.warn( 'Aisleza: an add-on failed in VR.', error ); // eslint-disable-line no-console
		}
	}

	/** An add-on's entry in the VR menu: { label, onChoose }. Returns a function that removes it. */
	addMenuItem( item ) {
		if ( ! item || typeof item.label !== 'string' || ! item.label || typeof item.onChoose !== 'function' ) {
			return () => {};
		}
		const it = { label: item.label.slice( 0, 60 ), onChoose: item.onChoose };
		this.items.push( it );
		return () => {
			this.items = this.items.filter( ( x ) => x !== it );
		};
	}

	/**
	 * An add-on's own panel in front of the shopper (only while in VR): { title, lines: [ text or
	 * { text, tone: 'ok' | 'bad', strong } ], buttons: [ { label, primary, onChoose } ], perRow,
	 * image: a picture's URL }. Returns { update( spec ), close(), isOpen() }, or null outside VR. A
	 * panel of the store's own (a product, the menu) replaces it: update() then does nothing, so an
	 * answer that arrives late never covers what the shopper opened meanwhile.
	 */
	addonPanel( spec ) {
		if ( ! this.active ) {
			return null;
		}
		const token = ( this.token = ( this.token || 0 ) + 1 );
		const mine = () => token === this.token && this.panel.spec && 'addon' === this.panel.spec.kind;
		const convert = ( sp ) => {
			const o = sp && typeof sp === 'object' ? sp : {};
			const lines = ( Array.isArray( o.lines ) ? o.lines : [] ).slice( 0, 8 ).map( ( l ) => ( 'string' === typeof l ? { text: l, max: 6 } : { text: String( l && l.text || '' ), tone: l && l.tone, strong: !! ( l && l.strong ), max: 6 } ) );
			const buttons = ( Array.isArray( o.buttons ) ? o.buttons : [] ).slice( 0, 9 ).filter( ( b ) => b && 'string' === typeof b.label ).map( ( b ) => ( {
				label: b.label.slice( 0, 60 ),
				kind: b.primary ? 'primary' : '',
				disabled: !! b.disabled,
				on: () => typeof b.onChoose === 'function' && this.run( b.onChoose )
			} ) );
			return { kind: 'addon', title: String( o.title || '' ).slice( 0, 120 ), lines, buttons, perRow: o.perRow, image: null };
		};
		const show = ( sp ) => {
			const conv = convert( sp );
			this.panel.show( conv );
			if ( sp && 'string' === typeof sp.image && sp.image ) {
				picture( { images: [ { src: sp.image } ] } ).then( ( img ) => {
					if ( img && mine() ) {
						conv.image = img;
						this.panel.show( conv );
					}
				} );
			}
		};
		show( spec );
		this.place();
		this.tag.hide();
		this.tagFor = 0;
		return {
			isOpen: () => !! ( this.active && mine() ),
			update: ( sp ) => {
				if ( mine() ) {
					show( sp );
				}
			},
			close: () => {
				if ( mine() ) {
					this.panel.hide();
				}
			}
		};
	}

	checkout() {
		this.afterExit = () => this.page.checkout();
		this.exit();
	}

	/** The product panel: picture, name, price and "Add to trolley" (or "Choose options"). */
	product( id ) {
		const w = this.w;
		const product = w.products.get( id );
		if ( ! product ) {
			return;
		}
		const token = ( this.token = ( this.token || 0 ) + 1 );
		const spec = ( image, status ) => {
			const info = w.o.describe( product );
			const can = typeof this.page.canAdd === 'function' && this.page.canAdd( id );
			const lines = [];
			const buttons = [];
			if ( info.out ) {
				lines.push( { text: text( this.t, 'vrOut' ), tone: 'bad', strong: true } );
			} else if ( can ) {
				buttons.push( { label: text( this.t, 'adding' === status ? 'vrAdding' : 'vrAdd' ), kind: 'primary', disabled: 'adding' === status, on: () => this.add( id ) } );
			} else if ( typeof this.page.openOutside === 'function' ) {
				lines.push( { text: text( this.t, 'vrChooseNote' ) } );
				buttons.push( { label: text( this.t, 'vrChoose' ), kind: 'primary', on: () => {
					this.afterExit = () => this.page.openOutside( id );
					this.exit();
				} } );
			}
			if ( 'added' === status ) {
				lines.unshift( { text: text( this.t, 'vrAdded' ), tone: 'ok', strong: true } );
				buttons.length = 0;
				buttons.push( { label: text( this.t, 'vrKeepShopping' ), on: () => this.panel.hide() } );
				if ( typeof this.page.checkout === 'function' ) {
					buttons.push( { label: text( this.t, 'vrCheckout' ), kind: 'primary', on: () => this.checkout() } );
				}
			} else if ( 'failed' === status ) {
				lines.unshift( { text: text( this.t, 'vrNotAdded' ), tone: 'bad' } );
			}
			// Compare (the page's list): add it or take it out; a full list says so.
			const cmp = this.page.compare;
			if ( 'added' !== status && cmp && typeof cmp.toggle === 'function' ) {
				const on = cmp.has( id );
				if ( this.state.full ) {
					lines.push( { text: String( this.t.compareFull || 'You can compare up to %d products. Take one out to add another.' ).replace( '%d', String( cmp.max || 3 ) ), tone: 'bad' } );
				}
				buttons.push( { label: cmp.label( on ), on: () => {
					this.state.full = null === cmp.toggle( id );
					this.redraw();
				} } );
			}
			if ( 'added' !== status ) {
				buttons.push( { label: text( this.t, 'vrClose' ), on: () => this.panel.hide() } );
			}
			return { kind: 'product', id, image, title: info.name, price: info.price, was: info.was, lines, buttons };
		};
		this.state = { id, image: null, status: '' };
		this.redraw = () => {
			if ( token === this.token && this.panel.spec && this.panel.spec.id === id ) {
				this.panel.show( spec( this.state.image, this.state.status ) );
			}
		};
		this.panel.show( spec( null, '' ) );
		this.place();
		this.tag.hide();
		this.tagFor = 0;
		picture( product ).then( ( img ) => {
			if ( img && token === this.token ) {
				this.state.image = img;
				this.redraw();
			}
		} );
	}

	add( id ) {
		if ( typeof this.page.add !== 'function' || 'adding' === this.state.status ) {
			return;
		}
		this.state.status = 'adding';
		this.redraw();
		Promise.resolve().then( () => this.page.add( id ) ).then( () => {
			this.state.status = 'added';
			this.w.bump();
			this.redraw();
		}, () => {
			this.state.status = 'failed';
			this.redraw();
		} );
	}

	destroy() {
		this.faded();
		if ( this.session ) {
			this.session.end().catch( () => {} );
		}
		if ( this.w.renderer ) {
			this.w.renderer.setAnimationLoop( null );
		}
		if ( this.panel ) {
			this.panel.dispose();
			this.tag.dispose();
			this.dark.geometry.dispose();
			this.dark.material.dispose();
		}
		if ( this.button ) {
			this.button.remove();
		}
		this.listeners = [];
	}
}
