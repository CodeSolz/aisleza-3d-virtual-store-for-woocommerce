/**
 * People shopping now: faint figures where other shoppers stand in the same store.
 *
 * The store page posts the shopper's place to its own site every few seconds and passes the answer here
 * (World.setPeople). Each figure glides to its newest place, fades in when someone arrives and out when they
 * leave, and fades away up close so nobody walks "through" a face. They are not solid and not clickable.
 */
import {
	CapsuleGeometry,
	Color,
	Group,
	Mesh,
	MeshStandardMaterial,
	SphereGeometry
} from 'three';

/** The most figures drawn at once. */
export const PEOPLE_MAX = 12;

const FAINT = 0.34; // Full opacity of a figure.
const JUMP = 6; // Further than this (m) from the last place: appear there instead of gliding.
const GLIDE = 0.9; // Per second: how fast a figure closes the gap to its newest place.

export class People {
	/**
	 * @param {object} world The World (scene, request, shopper).
	 * @param {string} accent The store's accent colour, which tints the figures a little.
	 */
	constructor( world, accent ) {
		this.world = world;
		this.list = new Map(); // id → figure.
		this.body = new CapsuleGeometry( 0.2, 0.86, 4, 10 );
		this.head = new SphereGeometry( 0.15, 14, 10 );
		this.accent = accent || '#1b2440';
		this.stop = null;
		this.hidden = new Set(); // Aliases not drawn (a Shop together friend, drawn by the add-on itself).
		this.last = [];
	}

	/** One figure (its own materials, so each fades on its own). */
	figure() {
		const mat = new MeshStandardMaterial( { color: this.accent, roughness: 0.9, transparent: true, opacity: 0, depthWrite: false } );
		mat.color.lerp( new Color( 0xdbe0eb ), 0.6 );
		const g = new Group();
		const body = new Mesh( this.body, mat );
		body.position.y = 0.63;
		const head = new Mesh( this.head, mat );
		head.position.y = 1.4;
		g.add( body, head );
		g.renderOrder = 2;
		g.traverse( ( o ) => {
			o.castShadow = false;
			o.receiveShadow = false;
		} );
		return { g, mat, at: { x: 0, z: 0, yaw: 0 }, to: { x: 0, z: 0, yaw: 0 }, fade: 0, gone: false, bob: Math.random() * 6 };
	}

	/**
	 * The newest places: [ { id, x, z, yaw } ] (metres, radians). Figures not in the list fade out.
	 *
	 * @param {Array} people Places.
	 */
	set( people ) {
		const seen = new Set();
		this.last = Array.isArray( people ) ? people : [];
		this.last.slice( 0, PEOPLE_MAX ).forEach( ( p ) => {
			if ( ! p || typeof p.id !== 'string' || ! Number.isFinite( p.x ) || ! Number.isFinite( p.z ) || this.hidden.has( p.id ) ) {
				return;
			}
			seen.add( p.id );
			let f = this.list.get( p.id );
			const yaw = Number.isFinite( p.yaw ) ? p.yaw : 0;
			if ( ! f ) {
				f = this.figure();
				f.at = { x: p.x, z: p.z, yaw };
				this.list.set( p.id, f );
				this.world.scene.add( f.g );
			} else if ( Math.hypot( p.x - f.at.x, p.z - f.at.z ) > JUMP ) {
				f.at = { x: p.x, z: p.z, yaw }; // Far away (a guided walk, a jump to an aisle): no long slide through shelves.
			}
			f.to = { x: p.x, z: p.z, yaw };
			f.gone = false;
		} );
		this.list.forEach( ( f, id ) => {
			if ( ! seen.has( id ) ) {
				f.gone = true;
			}
		} );
		this.run();
	}

	/**
	 * Animate. The ticker stays while figures stand in the store: it runs on every frame the store draws anyway
	 * (so a figure fades as the shopper walks up to it) and asks for more frames only while one moves or fades.
	 */
	run() {
		if ( ! this.stop && this.list.size ) {
			this.stop = this.world.addTicker( ( dt ) => this.tick( Math.min( dt || 0.016, 0.1 ) ) );
		}
		this.world.request();
	}

	/** One frame; true while something still moves or fades. */
	tick( dt ) {
		let busy = false;
		const me = this.world.shopper ? this.world.shopper() : null;
		const k = 1 - Math.exp( -dt * GLIDE * 2.2 );
		this.list.forEach( ( f, id ) => {
			const dx = f.to.x - f.at.x;
			const dz = f.to.z - f.at.z;
			const far = Math.hypot( dx, dz );
			if ( far > 0.02 ) {
				f.at.x += dx * k;
				f.at.z += dz * k;
				f.bob += dt * 9;
				busy = true;
			}
			let dy = f.to.yaw - f.at.yaw;
			dy = Math.atan2( Math.sin( dy ), Math.cos( dy ) );
			if ( Math.abs( dy ) > 0.01 ) {
				f.at.yaw += dy * k;
				busy = true;
			}
			const want = f.gone ? 0 : 1;
			if ( f.fade !== want ) {
				f.fade = want > f.fade ? Math.min( 1, f.fade + dt * 1.6 ) : Math.max( 0, f.fade - dt * 1.6 );
				busy = true;
			}
			if ( f.gone && f.fade <= 0 ) {
				f.g.removeFromParent();
				f.mat.dispose();
				this.list.delete( id );
				return;
			}
			const near = me ? Math.hypot( f.at.x - me.x, f.at.z - me.z ) : 9;
			f.mat.opacity = FAINT * f.fade * Math.max( 0, Math.min( 1, ( near - 0.7 ) / 1.1 ) );
			f.g.visible = f.mat.opacity > 0.01;
			f.g.position.set( f.at.x, far > 0.02 ? Math.abs( Math.sin( f.bob ) ) * 0.035 : 0, f.at.z );
			f.g.rotation.y = f.at.yaw;
		} );
		if ( ! this.list.size && this.stop ) {
			this.stop();
			this.stop = null;
		}
		return busy;
	}

	/** Don't draw the figure with this alias (or draw it again: on false); applies at once. */
	hide( alias, on ) {
		if ( on === false ) {
			this.hidden.delete( alias );
		} else {
			this.hidden.add( alias );
		}
		this.set( this.last );
	}

	/** How many figures stand in the store (for tests). */
	count() {
		let n = 0;
		this.list.forEach( ( f ) => {
			n += f.gone ? 0 : 1;
		} );
		return n;
	}

	/** Remove every figure. */
	clear() {
		if ( this.stop ) {
			this.stop();
			this.stop = null;
		}
		this.list.forEach( ( f ) => {
			f.g.removeFromParent();
			f.mat.dispose();
		} );
		this.list.clear();
	}
}
