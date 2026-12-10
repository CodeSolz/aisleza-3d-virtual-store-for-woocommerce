<?php
/**
 * Full-window layout for the configured store page only.
 *
 * @package Aisleza
 */

namespace Aisleza\Frontend;

defined( 'ABSPATH' ) || exit;

use Aisleza\Settings;

/**
 * When the merchant picks "Full window", the store page uses the add-on's own minimal
 * template (still with wp_head/wp_footer, so analytics, consent banners and the admin bar
 * keep working). Every other page, and the store page in "Inside my theme" mode, is left to
 * the theme.
 */
final class PageTemplate {

	/**
	 * Register hooks.
	 */
	public function boot(): void {
		add_filter( 'template_include', array( $this, 'template' ), 99 );
		add_filter( 'body_class', array( $this, 'body_class' ) );
	}

	/**
	 * Is the current request the configured store page?
	 */
	public static function is_store_page(): bool {
		$page_id = (int) Settings::get( 'page_id' );

		return $page_id > 0 && is_page( $page_id );
	}

	/**
	 * Is the store page open in Elementor's editor? The editor loads the page in a frame
	 * (?elementor-preview=ID) and needs the page content in it, which the full-window template
	 * leaves out: Elementor would never finish loading. Only for people who can edit the page.
	 */
	public static function in_builder(): bool {
		// phpcs:ignore WordPress.Security.NonceVerification.Recommended -- Read-only: picks a template for someone who can edit the page.
		$id = isset( $_GET['elementor-preview'] ) ? absint( wp_unslash( $_GET['elementor-preview'] ) ) : 0;

		return $id > 0 && (int) Settings::get( 'page_id' ) === $id && current_user_can( 'edit_post', $id );
	}

	/**
	 * Whether the store fills the window on this request: the "Full window" layout, on the store page.
	 */
	public static function fills_window(): bool {
		return 'full' === Settings::get( 'layout' ) && self::is_store_page() && ! self::in_builder();
	}

	/**
	 * Whether this request gets the full-window template.
	 */
	public static function active(): bool {
		return self::fills_window() && Shortcode::open_for_viewer() && ! post_password_required();
	}

	/**
	 * Swap the template.
	 *
	 * @param string $template Template path.
	 */
	public function template( $template ) {
		return self::active() ? AISLEZA_DIR . 'templates/store-page.php' : $template;
	}

	/**
	 * Body class for the store page.
	 *
	 * @param string[] $classes Classes.
	 * @return string[]
	 */
	public function body_class( $classes ) {
		if ( self::active() ) {
			$classes[] = 'aisleza-fullwindow';
		}

		return $classes;
	}
}
