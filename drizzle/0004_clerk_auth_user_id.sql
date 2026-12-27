-- Migrate users.auth_user_id from Supabase UUID (FK to auth.users) to Clerk text ID (e.g. user_...).
-- Existing rows are preserved; their auth_user_id is cast to text and will be linked by email on first Clerk sign-in.

DROP POLICY IF EXISTS "users_read_own" ON "users";
DROP POLICY IF EXISTS "users_insert_own" ON "users";
DROP POLICY IF EXISTS "users_update_own" ON "users";
DROP POLICY IF EXISTS "users_delete_own" ON "users";
ALTER TABLE "users" DISABLE ROW LEVEL SECURITY;

ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_auth_user_id_users_id_fk";
ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_auth_user_id_fkey";

ALTER TABLE "users"
  ALTER COLUMN "auth_user_id" TYPE text USING "auth_user_id"::text;

