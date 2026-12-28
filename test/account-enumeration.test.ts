import { databaseTest } from "./db/run";

databaseTest("answers that don't tell which accounts exist with PostgreSQL", "./test/db/account-enumeration.ts");
