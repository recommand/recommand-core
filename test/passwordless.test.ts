import { databaseTest } from "./db/run";

databaseTest("accounts without a password with PostgreSQL", "./test/db/passwordless.ts");
