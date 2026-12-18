<?php
/**
 * People shopping now: how many others are in the 3D store, and where (faint figures).
 *
 * Each shopper's browser posts its place every few seconds to this site (never to anyone else): a random id made
 * for that browser tab, the store page, and where it stands in the store. The answer is how many others are in the
 * same store and where they stand. Nothing about the person is kept (no IP address, account or cookie); a place
 * is forgotten two minutes after its browser stops posting.
 *
 * @package Aisleza
 */

namespace Aisleza\Rest;

defined( 'ABSPATH' ) || exit;

use Aisleza\Settings;

/**
 * The endpoint, its small table and the store config.
 */
final class People {

	public const ROUTE = '/people';

	public const DB_VERSION = '1';

	public const DB_OPTION = 'aisleza_people_db';

	/** Seconds between a browser's posts. */
	public const EVERY = 12;

	/** A place older than this (seconds) is no longer someone in the store. */
	public const FRESH = 35;

	/** Places older than this (seconds) are deleted. */
	public const FORGET = 120;

	/** The most figures sent back. */
	public const SHOWN = 12;

	/** The most places one store keeps (above this, new ones are not added). */
	public const ROOM_MAX = 300;

	/** The most other stores counted along with the shopper's own. */
	public const WITH_MAX = 12;

	/** Store-plan coordinates are kept within this (metres). */
	public const SPAN = 300;

	/**
	 * The table's name.
	 */
	public static function table(): string {
		global $wpdb;
		return $wpdb->prefix . 'aisleza_people';
	}

	/**
	 * Whether the store shows other shoppers.
	 */
	public static function on(): bool {
		/**
		 * People shopping now. Return false to switch it off.
		 *
		 * @param bool $on On (the "Show other shoppers" setting).
		 */
		return (bool) apply_filters( 'aisleza_people', (bool) Settings::get( 'people' ) );
	}

	/**
	 * The store config: where to post, how often, which store (false when off).
	 *
	 * @param int $room The store page's id.
	 * @return array<string,mixed>|false
	 */
	public static function config( int $room ) {
		if ( ! self::on() ) {
			return false;
		}
		return array(
			'url'   => esc_url_raw( rest_url( ProductContextController::NAMESPACE_V1 . self::ROUTE ) ),
			'room'  => (string) max( 0, $room ),
			'every' => self::EVERY,
		);
	}

	/**
	 * The route.
	 */
	public static function register_routes(): void {
		register_rest_route(
			ProductContextController::NAMESPACE_V1,
			self::ROUTE,
			array(
				'methods'             => \WP_REST_Server::CREATABLE,
				'callback'            => array( self::class, 'post' ),
				'permission_callback' => '__return_true', // Shoppers are visitors; nothing private is read or written.
				'args'                => array(
					'id'   => array(
						'type'     => 'string',
						'required' => true,
						'pattern'  => '^[a-f0-9]{16}$',
					),
					'room' => array(
						'type'    => 'string',
						'default' => '0',
						'pattern' => '^[0-9]{1,20}$',
					),
					'x'    => array( 'type' => array( 'number', 'null' ) ),
					'z'    => array( 'type' => array( 'number', 'null' ) ),
					'yaw'  => array( 'type' => array( 'number', 'null' ) ),
					'left' => array( 'type' => 'boolean' ),
					'with' => array( // Other stores of the same shop whose shoppers are counted too.
						'type'     => 'array',
						'default'  => array(),
						'maxItems' => self::WITH_MAX,
						'items'    => array(
							'type'    => 'string',
							'pattern' => '^[0-9]{1,20}$',
						),
					),
				),
			)
		);
	}

	/**
	 * Create the table once.
	 */
	public static function install(): void {
		if ( self::DB_VERSION === get_option( self::DB_OPTION ) ) {
			return;
		}
		global $wpdb;
		require_once ABSPATH . 'wp-admin/includes/upgrade.php';
		$table   = self::table();
		$charset = $wpdb->get_charset_collate();
		dbDelta(
			"CREATE TABLE {$table} (
  id char(16) NOT NULL,
  room varchar(20) NOT NULL DEFAULT '0',
  x int(11) NULL,
  z int(11) NULL,
  yaw smallint(6) NULL,
  seen int(10) unsigned NOT NULL,
  PRIMARY KEY  (id),
  KEY room_seen (room,seen)
) {$charset};"
		);
		update_option( self::DB_OPTION, self::DB_VERSION, true );
	}

	/**
	 * A coordinate in centimetres within the store plan, or null.
	 *
	 * @param mixed $v Metres.
	 */
	private static function cm( $v ): ?int {
		if ( ! is_numeric( $v ) || ! is_finite( (float) $v ) ) {
			return null;
		}
		return (int) round( max( -self::SPAN, min( self::SPAN, (float) $v ) ) * 100 );
	}

	/**
	 * A shopper's place: { n: others in the store, people: [ { id, x, z, yaw } ] }. With "with" (the rooms of the
	 * shop's other stores, which an add-on can open on the same page) n counts their shoppers too; the figures are
	 * only of the shopper's own store.
	 *
	 * @param \WP_REST_Request $request Request.
	 */
	public static function post( $request ): \WP_REST_Response {
		if ( ! self::on() ) {
			return self::answer(
				array(
					'n'      => 0,
					'people' => array(),
					'off'    => true,
				)
			);
		}
		global $wpdb;
		self::install();
		$table = self::table();
		$id    = (string) $request->get_param( 'id' );
		$room  = (string) $request->get_param( 'room' );
		$now   = time();
		if ( $request->get_param( 'left' ) ) {
			$wpdb->delete( $table, array( 'id' => $id ), array( '%s' ) ); // phpcs:ignore WordPress.DB.DirectDatabaseQuery -- Live places, never cached.
			return self::answer(
				array(
					'n'      => 0,
					'people' => array(),
				)
			);
		}
		$x   = self::cm( $request->get_param( 'x' ) );
		$z   = self::cm( $request->get_param( 'z' ) );
		$yaw = is_numeric( $request->get_param( 'yaw' ) ) ? (int) round( fmod( (float) $request->get_param( 'yaw' ), 2 * M_PI ) * 1000 ) : null;
		if ( null === $x || null === $z ) {
			$x   = null;
			$z   = null;
			$yaw = null; // The plain (2D) store: counted, no figure.
		}
		// phpcs:disable WordPress.DB.DirectDatabaseQuery -- Live places change every few seconds: never cached.
		$known = (int) $wpdb->get_var( $wpdb->prepare( 'SELECT COUNT(*) FROM %i WHERE id = %s', $table, $id ) );
		if ( $known || (int) $wpdb->get_var( $wpdb->prepare( 'SELECT COUNT(*) FROM %i WHERE room = %s AND seen >= %d', $table, $room, $now - self::FORGET ) ) < self::ROOM_MAX ) {
			$wpdb->replace(
				$table,
				array(
					'id'   => $id,
					'room' => $room,
					'x'    => $x,
					'z'    => $z,
					'yaw'  => $yaw,
					'seen' => $now,
				),
				array( '%s', '%s', '%d', '%d', '%d', '%d' )
			);
		}
		if ( 0 === wp_rand( 0, 19 ) ) {
			$wpdb->query( $wpdb->prepare( 'DELETE FROM %i WHERE seen < %d', $table, $now - self::FORGET ) );
		}
		$since  = $now - self::FRESH;
		$others = (int) $wpdb->get_var( $wpdb->prepare( 'SELECT COUNT(*) FROM %i WHERE room = %s AND seen >= %d AND id <> %s', $table, $room, $since, $id ) );
		$with   = array_diff( array_map( 'strval', (array) $request->get_param( 'with' ) ), array( $room ) );
		if ( $with ) {
			// A handful of rows at most: one per store with shoppers in it now.
			foreach ( (array) $wpdb->get_results( $wpdb->prepare( 'SELECT room, COUNT(*) AS n FROM %i WHERE seen >= %d AND id <> %s GROUP BY room', $table, $since, $id ), ARRAY_A ) as $r ) {
				$others += in_array( (string) $r['room'], $with, true ) ? (int) $r['n'] : 0;
			}
		}
		$rows = $wpdb->get_results( $wpdb->prepare( 'SELECT id, x, z, yaw FROM %i WHERE room = %s AND seen >= %d AND id <> %s AND x IS NOT NULL ORDER BY seen DESC LIMIT %d', $table, $room, $since, $id, self::SHOWN ), ARRAY_A );
		// phpcs:enable WordPress.DB.DirectDatabaseQuery
		$people = array();
		foreach ( (array) $rows as $r ) {
			$people[] = array(
				'id'  => substr( hash( 'sha256', $r['id'] . $id ), 0, 8 ), // Not the other browser's own id: nobody can post as it.
				'x'   => (int) $r['x'] / 100,
				'z'   => (int) $r['z'] / 100,
				'yaw' => null === $r['yaw'] ? 0 : (int) $r['yaw'] / 1000,
			);
		}
		return self::answer(
			array(
				'n'      => $others,
				'people' => $people,
			)
		);
	}

	/**
	 * A reply that no cache keeps.
	 *
	 * @param array<string,mixed> $data Data.
	 */
	private static function answer( array $data ): \WP_REST_Response {
		$r = new \WP_REST_Response( $data, 200 );
		$r->header( 'Cache-Control', 'no-store' );
		return $r;
	}
}
