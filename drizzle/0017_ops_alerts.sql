CREATE TABLE "ops_alerts" (
	"kind" varchar(40) PRIMARY KEY NOT NULL,
	"firing_since" timestamp with time zone,
	"notified_at" timestamp with time zone
);
