CREATE TABLE "backup_leases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "backup_leases_company_id_unique" UNIQUE("company_id"),
	CONSTRAINT "backup_leases_user_id_unique" UNIQUE("user_id")
);
