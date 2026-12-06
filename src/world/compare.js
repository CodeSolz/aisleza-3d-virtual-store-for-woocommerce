/**
 * Compare in 3D: two or three products side by side on a small table, drawn on a canvas of the
 * compare window (store.js). A scene of its own, apart from the store: nothing in the store moves
 * and the shopper's place stays as it was.
 *
 * The products wear the same packaging as on the shelves (their photo, name strip and stickers)
 * with a price tag in front; the table is the store's own wood. The table swings gently (not for
 * shoppers who asked for less motion) and turns with a drag. Frames are drawn only while it moves.
 */
import {
	BoxGeometry,
	CylinderGeometry,
	DirectionalLight,
	Group,
	HemisphereLight,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	NeutralToneMapping,
	PerspectiveCamera,
	PlaneGeometry,
	Scene,
	SRGBColorSpace,
	Color,
	WebGLRenderer
} from 'three';
import { SHELF } from './scene.js';
import { drawPackaging, loadImage, makeCanvas, shadowCanvas, tagCanvas, tint, toTexture, woodCanvas } from './textures.js';

export const COMPARE_MAX = 3;
const TOP_Y = 0.74; // Table height (m).
const STEP = 0.7; // Product centre to product centre.
const DEPTH = 0.7;

/**
 * Draw items on canvas. items: [ { info, image } ] — info as the store's describe( product ) gives it
 * (name, price, was, stickers, labels) plus accent; image: the product photo's URL. opts: { skin (resolved),
 * accent, reducedMotion: () => bool }. Returns { update( items ), destroy() }, or null without WebGL.
 */
export function compareStage( canvas, items, opts ) {
	let renderer;
	try {
		renderer = new WebGLRenderer( { canvas, antialias: true, alpha: false, powerPreference: 'low-power' } );
	} catch ( e ) {
		return null;
	}
	const S = opts.skin;
	const accent = opts.accent || S.palette.sign;
	const still = () => typeof opts.reducedMotion === 'function' && opts.reducedMotion();
	renderer.outputColorSpace = SRGBColorSpace;
	renderer.toneMapping = NeutralToneMapping;
	renderer.setPixelRatio( Math.min( 2, window.devicePixelRatio || 1 ) );

	const scene = new Scene();
	// The store's wall colour, lit a little brighter behind the table (a soft pool of light).
	const glow = makeCanvas( 256, 128 );
	const g = glow.getContext( '2d' );
	const pool = g.createRadialGradient( 128, 70, 4, 128, 70, 150 );
	pool.addColorStop( 0, tint( S.palette.plaster, 0.28 ) );
	pool.addColorStop( 1, S.palette.plaster );
	g.fillStyle = pool;
	g.fillRect( 0, 0, 256, 128 );
	scene.background = toTexture( glow );
	scene.add( new HemisphereLight( 0xffffff, new Color( S.palette.stone ), 2.4 ) );
	const sun = new DirectionalLight( 0xffffff, 2.2 );
	sun.position.set( -1.4, 3, 2.6 );
	scene.add( sun );
	const camera = new PerspectiveCamera( 32, 2, 0.1, 20 );

	const disposables = [ scene.background ];
	const keep = ( x ) => {
		disposables.push( x );
		return x;
	};
	const woodTex = keep( toTexture( woodCanvas( S, S.palette.shelfWood ) ) );
	const wood = keep( new MeshStandardMaterial( { map: woodTex, roughness: 0.5 } ) );
	const dark = keep( new MeshStandardMaterial( { color: S.palette.woodDark, roughness: 0.6 } ) );
	const side = keep( new MeshStandardMaterial( { color: accent, roughness: 0.8 } ) );
	const shadowTex = keep( toTexture( shadowCanvas( S ) ) );
	const shadow = keep( new MeshBasicMaterial( { map: shadowTex, transparent: true, depthWrite: false } ) );
	const boxGeo = keep( new BoxGeometry( SHELF.boxW, SHELF.boxH, SHELF.boxD ) );
	const legGeo = keep( new CylinderGeometry( 0.025, 0.02, TOP_Y - 0.04, 12 ) );
	const plane = keep( new PlaneGeometry( 1, 1 ) );

	const table = new Group(); // Everything that turns.
	scene.add( table );
	let top = null;
	let floorShadow = null;
	let legs = [];
	let made = []; // This set's own textures and materials.
	let width = 0;
	let token = 0;

	const state = { yaw: 0, drag: null, t: 0, raf: 0, last: 0, dirty: true, gone: false };

	function request() {
		state.dirty = true;
		if ( ! state.raf && ! state.gone ) {
			state.last = performance.now();
			state.raf = requestAnimationFrame( frame );
		}
	}

	function clear() {
		made.forEach( ( x ) => x.dispose() );
		made = [];
		[ top, floorShadow ].concat( legs ).forEach( ( m ) => m && m.removeFromParent() );
		legs = [];
		table.children.slice().forEach( ( c ) => c.removeFromParent() );
	}

	function update( list ) {
		const my = ++token;
		clear();
		const n = Math.max( 1, Math.min( COMPARE_MAX, list.length ) );
		width = n * STEP + 0.3;
		const topGeo = new BoxGeometry( width, 0.05, DEPTH );
		made.push( topGeo );
		top = new Mesh( topGeo, wood );
		top.position.y = TOP_Y - 0.025;
		table.add( top );
		const lx = width / 2 - 0.09;
		const lz = DEPTH / 2 - 0.09;
		[ [ -lx, -lz ], [ lx, -lz ], [ -lx, lz ], [ lx, lz ] ].forEach( ( [ x, z ] ) => {
			const leg = new Mesh( legGeo, dark );
			leg.position.set( x, ( TOP_Y - 0.04 ) / 2, z );
			table.add( leg );
			legs.push( leg );
		} );
		floorShadow = new Mesh( plane, shadow );
		floorShadow.rotation.x = -Math.PI / 2;
		floorShadow.scale.set( width * 1.35, DEPTH * 1.9, 1 );
		floorShadow.position.y = 0.002;
		table.add( floorShadow );

		list.slice( 0, COMPARE_MAX ).forEach( ( item, k ) => {
			const x = ( k - ( n - 1 ) / 2 ) * STEP;
			const info = Object.assign( {}, item.info, { accent } );
			const packCanvas = makeCanvas( 256, 320 );
			drawPackaging( packCanvas, null, info );
			const packTex = toTexture( packCanvas );
			const pack = new MeshStandardMaterial( { map: packTex, roughness: 0.55 } );
			made.push( packTex, pack );
			const box = new Mesh( boxGeo, [ side, side, side, side, pack, side ] );
			box.position.set( x, TOP_Y + SHELF.boxH / 2, -0.04 );
			box.rotation.y = -x * 0.22; // Turned a little towards the middle, as set out on a table.
			table.add( box );
			loadImage( item.image || '' ).then( ( image ) => {
				if ( my !== token || state.gone || ! image ) {
					return;
				}
				drawPackaging( packCanvas, image, info );
				packTex.needsUpdate = true;
				request();
			} );
			// The price tag, leaning back a little at the table's front edge.
			const tagTex = toTexture( tagCanvas( info.name, info.price, info.was, accent ) );
			const tagMat = new MeshBasicMaterial( { map: tagTex, toneMapped: false } );
			made.push( tagTex, tagMat );
			const tag = new Mesh( plane, tagMat );
			tag.scale.set( 0.56, 0.14, 1 );
			tag.position.set( x, TOP_Y + 0.075, DEPTH / 2 - 0.08 );
			tag.rotation.x = -0.35;
			table.add( tag );
		} );
		fit();
		request();
	}

	/** Size the drawing to the canvas and frame the whole table. */
	function fit() {
		const w = canvas.clientWidth || 600;
		const h = canvas.clientHeight || 260;
		renderer.setSize( w, h, false );
		camera.aspect = w / h;
		const vHalf = ( camera.fov * Math.PI ) / 360;
		const hHalf = Math.atan( Math.tan( vHalf ) * camera.aspect );
		// Far enough back that the table (and the boxes on it) fits both ways, with a margin.
		const across = ( width / 2 + 0.12 ) / Math.tan( hHalf );
		// The boxes and their price tags fill the height: the table's legs may leave the picture.
		const up = 0.36 / Math.tan( vHalf );
		const dist = Math.max( 1.2, across, up ) + DEPTH / 2;
		camera.position.set( 0, TOP_Y + 0.2 + dist * 0.2, dist );
		camera.lookAt( 0, TOP_Y + 0.16, 0 );
		camera.updateProjectionMatrix();
		request();
	}

	function frame( now ) {
		state.raf = 0;
		if ( state.gone ) {
			return;
		}
		const dt = Math.min( 0.05, ( now - state.last ) / 1000 );
		state.last = now;
		const swing = ! still() && ! state.drag && ! document.hidden;
		if ( swing ) {
			state.t += dt;
		}
		table.rotation.y = state.yaw + ( still() ? 0 : Math.sin( state.t * 0.45 ) * 0.16 );
		if ( state.dirty || swing ) {
			renderer.render( scene, camera );
			state.dirty = false;
		}
		if ( swing && canvas.isConnected ) {
			state.raf = requestAnimationFrame( frame );
		}
	}

	// Turn the table with a drag (mouse, finger or pen); arrow keys on the focused canvas.
	const onDown = ( e ) => {
		state.drag = { x: e.clientX, yaw: state.yaw };
		canvas.setPointerCapture( e.pointerId );
	};
	const onMove = ( e ) => {
		if ( state.drag ) {
			state.yaw = Math.max( -1.2, Math.min( 1.2, state.drag.yaw + ( e.clientX - state.drag.x ) * 0.008 ) );
			request();
		}
	};
	const onUp = () => {
		state.drag = null;
		request();
	};
	const onKey = ( e ) => {
		if ( 'ArrowLeft' === e.key || 'ArrowRight' === e.key ) {
			e.preventDefault();
			state.yaw = Math.max( -1.2, Math.min( 1.2, state.yaw + ( 'ArrowLeft' === e.key ? -0.2 : 0.2 ) ) );
			request();
		}
	};
	canvas.addEventListener( 'pointerdown', onDown );
	canvas.addEventListener( 'pointermove', onMove );
	canvas.addEventListener( 'pointerup', onUp );
	canvas.addEventListener( 'pointercancel', onUp );
	canvas.addEventListener( 'keydown', onKey );
	const onVisible = () => ! document.hidden && request();
	document.addEventListener( 'visibilitychange', onVisible );
	const resizer = typeof ResizeObserver === 'function' ? new ResizeObserver( fit ) : null;
	if ( resizer ) {
		resizer.observe( canvas );
	}

	update( items );

	return {
		update,
		destroy() {
			if ( state.gone ) {
				return;
			}
			state.gone = true;
			cancelAnimationFrame( state.raf );
			if ( resizer ) {
				resizer.disconnect();
			}
			document.removeEventListener( 'visibilitychange', onVisible );
			canvas.removeEventListener( 'pointerdown', onDown );
			canvas.removeEventListener( 'pointermove', onMove );
			canvas.removeEventListener( 'pointerup', onUp );
			canvas.removeEventListener( 'pointercancel', onUp );
			canvas.removeEventListener( 'keydown', onKey );
			clear();
			disposables.forEach( ( x ) => x.dispose() );
			renderer.dispose();
			renderer.forceContextLoss();
		}
	};
}
