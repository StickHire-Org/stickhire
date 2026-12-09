#!/bin/sh
# Runs once when the local Postgres container is first created.
# Creates the test database and the restricted app role in both databases.
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres -c "CREATE DATABASE stickhire_test"
for db in stickhire stickhire_test; do
  psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$db" \
    -v app_password=stickhire_app_local_only -v dbname="$db" \
    -f /stickhire-db/app-role.sql
done
