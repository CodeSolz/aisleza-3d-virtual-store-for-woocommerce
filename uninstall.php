<?php
/**
 * Uninstall: remove the add-on's settings. The store page is the merchant's content and stays.
 *
 * @package Aisleza
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

delete_option( 'aisleza_settings' );
delete_option( 'aisleza_people_db' );
global $wpdb;
$wpdb->query( $wpdb->prepare( 'DROP TABLE IF EXISTS %i', $wpdb->prefix . 'aisleza_people' ) ); // phpcs:ignore WordPress.DB.DirectDatabaseQuery,WordPress.DB.PreparedSQL.NotPrepared -- Uninstall: the people-shopping-now table.
delete_option( 'aisleza_migration' ); // Written by pre-release builds only; removed if present.
