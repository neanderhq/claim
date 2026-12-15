CREATE TABLE "signup_publisher_verifications" (
	"config_key" text PRIMARY KEY NOT NULL,
	"email_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
