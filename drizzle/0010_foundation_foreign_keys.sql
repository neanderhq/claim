DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invitations_company_id_team_id_teams_company_id_id_fk' AND conrelid = 'public.invitations'::regclass) THEN
    ALTER TABLE "invitations" ADD CONSTRAINT "invitations_company_id_team_id_teams_company_id_id_fk" FOREIGN KEY ("company_id","team_id") REFERENCES "public"."teams"("company_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invitations_company_id_invited_by_memberships_company_id_id_fk' AND conrelid = 'public.invitations'::regclass) THEN
    ALTER TABLE "invitations" ADD CONSTRAINT "invitations_company_id_invited_by_memberships_company_id_id_fk" FOREIGN KEY ("company_id","invited_by") REFERENCES "public"."memberships"("company_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'team_members_company_id_team_id_teams_company_id_id_fk' AND conrelid = 'public.team_members'::regclass) THEN
    ALTER TABLE "team_members" ADD CONSTRAINT "team_members_company_id_team_id_teams_company_id_id_fk" FOREIGN KEY ("company_id","team_id") REFERENCES "public"."teams"("company_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'team_members_company_id_member_id_memberships_company_id_id_fk' AND conrelid = 'public.team_members'::regclass) THEN
    ALTER TABLE "team_members" ADD CONSTRAINT "team_members_company_id_member_id_memberships_company_id_id_fk" FOREIGN KEY ("company_id","member_id") REFERENCES "public"."memberships"("company_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
