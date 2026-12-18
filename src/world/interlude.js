/**
 * Something an add-on shows while the store changes: World.replace( next, { show } ).
 *
 * It has a scene of its own in the old store's light, where the shopper stands as they stood, with a
 * camera and a trolley like theirs. The real ones are already being set up in the next store, so neither
 * disturbs the other. Not in a headset, which follows the head and nothing else.
 */
import { Group, Object3D } from 'three';
import { free, heldBy, keepShaders, nextFrame } from './change.js';

/** A copy that shares its shapes and pictures. Without the notes (userData), which three.js would copy picture by picture. */
function twin( object ) {
	const notes = [];
	object.traverse( ( o ) => {
		notes.push( [ o, o.userData ] );
		o.userData = {};
	} );
	const copy = object.clone();
	notes.forEach( ( [ o, userData ] ) => {
		o.userData = userData;
	} );
	return copy;
}

/**
 * Prepare what `build` shows, before the old store goes. build( stage ) adds to stage.batch and
 * stage.group, as a fixture does, and returns { frame( dt, ready ), end() }. Returns { run(), finish() },
 * or null when there is nothing to show.
 */
export function interlude( world, build, Batch ) {
	if ( typeof build !== 'function' || ( world.vr && world.vr.active ) ) {
		return null;
	}
	const r = world.renderer;
	const scene = world.litScene( world.envMap, true );
	const exposure = r.toneMappingExposure;
	const shopper = new Object3D();
	const camera = world.camera.clone();
	const trolley = twin( world.trolley );
	shopper.position.copy( world.body.position );
	shopper.rotation.copy( world.body.rotation );
	shopper.add( camera, trolley );
	const group = new Group();
	const batch = new Batch();
	let act = null;
	try {
		act = build( { scene, group, batch, shopper, camera, trolley, L: world.L } );
		batch.flush( group );
	} catch ( error ) {
		console.warn( 'Aisleza: an add-on\'s show between two stores failed and was left out.', error ); // eslint-disable-line no-console
	}
	if ( ! act || typeof act.frame !== 'function' ) {
		free( heldBy( [ group ] ) );
		return null;
	}
	scene.add( group, shopper );

	let ready = false;
	let over = null; // A promise: the show has ended.
	let stopped = false;
	let cleared = false;
	const play = async () => {
		let last = performance.now();
		for ( ;; ) {
			await nextFrame( world );
			// A newer change, a headset put on or the store closed: no more show.
			if ( stopped || world.destroyed || world.nextReplace || world.vr.active ) {
				return;
			}
			const now = performance.now();
			const dt = Math.min( 0.1, ( now - last ) / 1000 );
			last = now;
			try {
				if ( false === act.frame( dt, ready ) ) {
					return;
				}
			} catch ( error ) {
				console.warn( 'Aisleza: an add-on\'s show between two stores failed and was stopped.', error ); // eslint-disable-line no-console
				return;
			}
			camera.aspect = world.camera.aspect;
			camera.fov = world.camera.fov;
			camera.updateProjectionMatrix();
			const next = r.toneMappingExposure; // The next store's, which is being made ready with the same renderer.
			r.toneMappingExposure = exposure;
			r.render( scene, camera );
			r.toneMappingExposure = next;
		}
	};
	return {
		/** Start, once the old store has gone. */
		run() {
			over = play();
		},
		/** The next store is ready: let the show come to its end (or, with `now`, stop it), then clear it away. */
		async finish( now ) {
			ready = true;
			stopped = !! now;
			await over;
			if ( cleared ) {
				return;
			}
			cleared = true;
			try {
				if ( typeof act.end === 'function' ) {
					act.end();
				}
			} catch ( error ) {
				console.warn( 'Aisleza: an add-on\'s show between two stores failed to clean up.', error ); // eslint-disable-line no-console
			}
			shopper.removeFromParent(); // The trolley's shapes and pictures are the real one's too.
			const held = heldBy( [ scene ] );
			if ( ! world.destroyed ) {
				keepShaders( r, held );
				r.renderLists.dispose();
			}
			free( held );
			scene.clear();
		}
	};
}
