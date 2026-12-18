/**
 * Helpers for changing the store in place (World.replace): what an add-on holds of one store, freeing
 * the old store's things, and doing the work in small parts so the page never freezes.
 */
import { SRGBColorSpace, WebGLRenderTarget } from 'three';

const SLICE = 6; // Milliseconds of work between two frames.
const PICTURES = 2e6; // Pixels sent to the graphics chip between two frames. A large picture takes it about 30 ms.
const CHIP_WAIT = 400; // ms. The longest a slice waits for the graphics chip.

const nothing = () => {};
const stopNothing = () => nothing;

/** What these return once the store they were asked on has gone: the store now open isn't theirs to change. */
const ENDED = {
	addTicker: stopNothing,
	addObject: stopNothing,
	addHtml: stopNothing,
	addListEntry: stopNothing,
	addVrMenuItem: stopNothing,
	onVr: stopNothing,
	onLite: nothing,
	onDestroy: nothing,
	setRig: nothing,
	setView: nothing,
	setPeople: nothing,
	walkTo: nothing,
	walkToAisle: nothing,
	walkToCounter: nothing,
	walkToProduct: () => false,
	teleportToAisle: nothing,
	productSpot: () => null,
	vrPanel: () => null,
	capture: () => null,
	hidePerson: () => Promise.resolve( false ),
	enterVr: () => Promise.resolve( false )
};

/**
 * The store as add-ons get it (onCreate, a fixture's ctx.store): the World itself, for as long as this
 * store is open. After World.replace() the World lives on with another store in it, but this handle says
 * destroyed, and an add-on's late answer (a video that loaded, a walk) can no longer touch the new store.
 * That is what add-ons were always told after a rebuild, so they need nothing new.
 * Returns { world: the handle, end() }.
 */
export function storeHandle( world ) {
	let ended = false;
	let undo = []; // Takes out what stays with the World (VR, lite mode) when the store goes.
	const bound = new Map();
	const handle = new Proxy( world, {
		get( target, key ) {
			if ( 'destroyed' === key ) {
				return ended || !! target.destroyed;
			}
			const value = target[ key ];
			if ( typeof value !== 'function' ) {
				return value;
			}
			if ( ! bound.has( value ) ) {
				bound.set( value, ( ...args ) => {
					if ( ended && Object.prototype.hasOwnProperty.call( ENDED, key ) ) {
						return ENDED[ key ]();
					}
					const out = value.apply( target, args );
					if ( 'onVr' === key || 'addVrMenuItem' === key ) {
						undo.push( out );
					} else if ( 'onLite' === key ) {
						undo.push( () => {
							target.liteFns = target.liteFns.filter( ( fn ) => fn !== args[ 0 ] );
						} );
					}
					return out;
				} );
			}
			return bound.get( value );
		},
		set( target, key, value ) {
			target[ key ] = value;
			return true;
		}
	} );
	return {
		world: handle,
		end() {
			ended = true;
			undo.splice( 0 ).forEach( ( fn ) => fn() );
			undo = [];
		}
	};
}

/**
 * Everything under these objects that holds memory on the graphics chip. Listed before the add-ons'
 * clean-ups run, because those take their objects out of the store without freeing them.
 */
export function heldBy( roots ) {
	const held = new Set();
	const texture = ( v ) => {
		// Reflections (drawn by the renderer itself, shared by every store) stay.
		if ( v && v.isTexture && ! v.isRenderTargetTexture ) {
			held.add( v );
		}
	};
	roots.forEach( ( root ) => root.traverse( ( o ) => {
		if ( o.geometry ) {
			held.add( o.geometry );
		}
		[].concat( o.material || [] ).forEach( ( m ) => {
			Object.keys( m ).forEach( ( k ) => texture( m[ k ] ) );
			Object.keys( m.uniforms || {} ).forEach( ( k ) => texture( m.uniforms[ k ] && m.uniforms[ k ].value ) );
			held.add( m );
		} );
		if ( o.isInstancedMesh ) {
			held.add( o );
		}
		if ( o.skeleton ) {
			held.add( o.skeleton );
		}
	} ) );
	return held;
}

/** Free what heldBy listed. Anything used again later (a shared box shape) is simply uploaded again. */
export function free( held ) {
	held.forEach( ( x ) => typeof x.dispose === 'function' && x.dispose() );
	held.clear();
}

const isShader = ( type ) => 'ShaderMaterial' === type || 'RawShaderMaterial' === type;
const kept = new WeakMap(); // Renderer → { programs, materials }.

/**
 * Keep the shaders built so far when the store that used them goes (held: its things, from heldBy): the
 * next store needs nearly all of them, and building them again can stop the graphics chip for 0.3 s.
 * three.js drops a shader with its last material, so each one is counted once more here. An add-on's own
 * shader (ShaderMaterial) is known by its first material instead, which is therefore not freed. They are
 * few (a couple of dozen over every design) and go with the renderer.
 */
export function keepShaders( renderer, held ) {
	if ( ! kept.has( renderer ) ) {
		kept.set( renderer, { programs: new Set(), materials: new Map() } );
	}
	const { programs, materials } = kept.get( renderer );
	( renderer.info.programs || [] ).forEach( ( program ) => {
		if ( ! isShader( program.type ) && ! programs.has( program ) ) {
			programs.add( program );
			program.usedTimes++;
		}
	} );
	held.forEach( ( m ) => {
		if ( ! m.isMaterial || ! isShader( m.type ) || ! renderer.properties.get( m ).currentProgram ) {
			return;
		}
		const code = m.vertexShader + '|' + m.fragmentShader;
		if ( ! materials.has( code ) ) {
			materials.set( code, m );
		}
		if ( materials.get( code ) === m ) {
			held.delete( m );
		}
	} );
}

/**
 * The next frame. A headset draws with its own clock, and a hidden tab draws no frames at all, so
 * neither may hold the work up.
 */
export function nextFrame( world ) {
	return new Promise( ( done ) => {
		if ( world.vr && world.vr.active ) {
			setTimeout( done, 12 );
			return;
		}
		const late = setTimeout( done, 120 );
		window.requestAnimationFrame( () => {
			clearTimeout( late );
			done();
		} );
	} );
}

/**
 * Until the graphics chip has done all it was given. It works on after a call returns, so more and more
 * would pile up behind it, and the page could show nothing until the whole pile was done.
 */
async function caughtUp( world ) {
	const gl = world.renderer.getContext();
	const fence = gl.fenceSync && gl.fenceSync( gl.SYNC_GPU_COMMANDS_COMPLETE, 0 );
	if ( ! fence ) {
		return nextFrame( world );
	}
	gl.flush();
	const until = performance.now() + CHIP_WAIT;
	do {
		await nextFrame( world );
	} while ( ! world.destroyed && performance.now() < until && gl.getSyncParameter( fence, gl.SYNC_STATUS ) === gl.UNSIGNALED );
	gl.deleteSync( fence );
}

/** Work in slices: await rest() between parts, and it waits for the next frame once this one is used up. */
export function slices( world ) {
	let since = performance.now();
	return {
		rest: async () => {
			if ( performance.now() - since >= SLICE ) {
				await caughtUp( world );
				since = performance.now();
			}
		}
	};
}

/**
 * Send the store's pictures to the graphics chip a few at a time, instead of all in its first frame.
 * Counted by size: handing one over takes no time here, but the chip needs some for each.
 */
export async function sendPictures( world, work ) {
	const held = heldBy( [ world.scene ] );
	let sent = 0;
	for ( const x of held ) {
		if ( world.destroyed ) {
			return;
		}
		if ( x.isTexture && x.image && x.version > 0 ) {
			world.renderer.initTexture( x );
			sent += ( x.image.width || 0 ) * ( x.image.height || 0 );
			if ( sent >= PICTURES ) {
				sent = 0;
				await caughtUp( world );
			} else {
				await work.rest();
			}
		}
	}
}

/**
 * Draw every part of the store once, out of sight and a few at a time: browsers finish a shader and
 * send a shape only when it is first drawn, which would freeze the store's first frame. Not in a
 * headset, whose frames must not be interrupted.
 */
export async function firstDraw( world, work ) {
	if ( world.vr && world.vr.active ) {
		return;
	}
	const r = world.renderer;
	const target = new WebGLRenderTarget( 32, 32 );
	// Drawn with the same shaders as the screen: three.js would otherwise build others for a picture.
	target.isXRRenderTarget = true;
	target.texture.colorSpace = SRGBColorSpace;
	const shaders = new Set();
	const parts = [];
	world.scene.traverse( ( o ) => ( o.isMesh || o.isPoints ) && parts.push( { o, visible: o.visible, culled: o.frustumCulled } ) );
	parts.forEach( ( { o } ) => {
		o.visible = false;
	} );
	for ( const { o, culled } of parts ) {
		if ( world.destroyed || ( world.vr && world.vr.active ) ) {
			break;
		}
		o.visible = true;
		o.frustumCulled = false;
		r.setRenderTarget( target );
		r.render( world.scene, world.camera );
		r.setRenderTarget( null );
		o.visible = false;
		o.frustumCulled = culled;
		// A shader's first draw is the slow part, and the graphics chip does it after this returns: the
		// next part waits for the next frame. The rest go by the time they take here.
		const fresh = [].concat( o.material ).filter( ( m ) => {
			const program = m && r.properties.get( m ).currentProgram;
			return program && ! shaders.has( program ) && shaders.add( program );
		} );
		if ( fresh.length ) {
			await caughtUp( world );
		} else {
			await work.rest();
		}
	}
	parts.forEach( ( { o, visible } ) => {
		o.visible = visible;
	} );
	target.dispose();
}
