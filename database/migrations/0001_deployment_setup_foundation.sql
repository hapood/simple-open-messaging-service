CREATE TABLE "EncryptedSecret" (
  "key" varchar(128) PRIMARY KEY NOT NULL,
  "envelope" text NOT NULL,
  "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

ALTER TABLE "LocalFederationRoot"
  DROP COLUMN "rootPrivateKey";

ALTER TABLE "LocalFederationSigningKey"
  DROP COLUMN "privateKey";

ALTER TABLE "IdentityNamespace"
  ALTER COLUMN "domain" DROP NOT NULL;
