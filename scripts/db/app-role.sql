-- Creates the restricted role the application connects as.
-- Run once per database by the database owner (local, CI, and production
-- infrastructure setup). The password is passed in as :'app_password'.
--
-- Why two roles: migrations run as the owner, the app runs as stickhire_app.
-- stickhire_app is not the table owner and not a superuser, so the
-- row-level security policies always apply to it.

SELECT format('CREATE ROLE stickhire_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stickhire_app')
\gexec

GRANT CONNECT ON DATABASE :"dbname" TO stickhire_app;
GRANT USAGE ON SCHEMA public TO stickhire_app;

-- Tables created later by the owner (through migrations) are usable by the
-- app by default. Individual migrations revoke rights where needed, for
-- example UPDATE and DELETE on audit_log.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stickhire_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO stickhire_app;
