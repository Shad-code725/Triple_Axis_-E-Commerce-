-- Runs once, when the local database volume is created.
-- The API's login role owns nothing and inherits nothing: each request transaction runs SET LOCAL ROLE
-- to app_public, app_user or app_service (ADR 0003, 0004). Those roles come with migration 07, so
-- `pnpm local:setup` grants them to this role after migrating.
CREATE ROLE mercado_api LOGIN NOINHERIT PASSWORD 'mercado_api';
