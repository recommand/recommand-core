import { beforeEach, expect, mock, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/pg-proxy';
const sqlite = new Database(':memory:');
sqlite.exec('CREATE TABLE team_members (team_id TEXT, user_id TEXT)');
sqlite.exec("CREATE TABLE user_permissions (team_id TEXT, user_id TEXT, permission_id TEXT DEFAULT 'test.read')");
// Removal first checks that the team keeps a manager
sqlite.exec("CREATE TABLE team_member_roles (team_id TEXT, user_id TEXT, role_id TEXT DEFAULT 'role_test')");
sqlite.exec('CREATE TABLE teams (id TEXT)');
sqlite.exec('CREATE TABLE users (id TEXT, email_verified INTEGER, is_admin INTEGER)');
sqlite.exec('CREATE TABLE api_keys (id TEXT, team_id TEXT, user_id TEXT)');
sqlite.exec('CREATE TABLE principal_permissions (principal_type TEXT, principal_id TEXT, team_id TEXT, permission_id TEXT)');
sqlite.exec('CREATE TABLE principal_global_permissions (principal_type TEXT, principal_id TEXT, permission_id TEXT)');
// Removing a member also removes the team from their OAuth grants
sqlite.exec('CREATE TABLE oauth_grants (id TEXT, user_id TEXT)');
const members = [
  ['one', 'alice'],
  ['two', 'alice'],
  ['one', 'bob'],
] as const;
let failDeletion = false;
const db = drizzle(async (query, params) => {
  if (failDeletion && query.includes('delete from "team_members"'))
    throw new Error('injected failure');
  const values: string[] = [];
  // SQLite has no row locks
  const statement = query.replace(/ for (no key update|update|share)$/, '').replace(/\$(\d+)/g, (_, index) => {
    values.push(params[Number(index) - 1]);
    return '?';
  });
  return { rows: sqlite.prepare(statement).values(...values) };
});
mock.module('@recommand/db', () => ({
  db: {
    delete: db.delete.bind(db),
    transaction: async (run: (tx: typeof db) => Promise<unknown>) => {
      sqlite.exec('BEGIN');
      try {
        const result = await run(db);
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  },
}));
const emitted = mock(async () => {});
mock.module('@core/lib/backend-events', () => ({
  CORE_BACKEND_EVENTS: { TEAM_MEMBER_REMOVED: 'team.member.removed' },
  emitBackendEvent: emitted,
}));
const { removeTeamMember } = await import('../data/team-members');
beforeEach(() => {
  emitted.mockClear();
  failDeletion = false;
  ['team_members', 'user_permissions', 'team_member_roles'].forEach((table) => {
    sqlite.exec(`DELETE FROM ${table}`);
    members.forEach(([team, user]) => {
      sqlite.prepare(`INSERT INTO ${table} (team_id, user_id) VALUES (?, ?)`).run(team, user);
    });
  });
  sqlite.exec('DELETE FROM api_keys; DELETE FROM principal_permissions; DELETE FROM principal_global_permissions');
  members.forEach(([team, user]) => {
    sqlite.prepare('INSERT INTO api_keys VALUES (?, ?, ?)').run(`key_${team}_${user}`, team, user);
    sqlite.prepare("INSERT INTO principal_permissions VALUES ('api_key', ?, ?, 'test.read')").run(`key_${team}_${user}`, team);
    sqlite.prepare("INSERT INTO principal_global_permissions VALUES ('api_key', ?, 'test.global')").run(`key_${team}_${user}`);
  });
});
test("removal deletes only the member's keys, their grants and permissions in the selected team", async () => {
  await removeTeamMember('one', 'alice');
  ['team_members', 'api_keys', 'user_permissions', 'team_member_roles'].forEach((table) => {
    expect(
      sqlite.prepare(`SELECT team_id, user_id FROM ${table} ORDER BY team_id, user_id`).values(),
    ).toEqual([
      ['one', 'bob'],
      ['two', 'alice'],
    ]);
  });
  ['principal_global_permissions', 'principal_permissions'].forEach((table) => {
    expect(sqlite.prepare(`SELECT principal_id FROM ${table} ORDER BY principal_id`).values()).toEqual([
      ['key_one_bob'],
      ['key_two_alice'],
    ]);
  });
  expect(emitted).toHaveBeenCalledTimes(1);
});
test('failed removal rolls back credential deletion and does not emit success', async () => {
  failDeletion = true;
  await expect(removeTeamMember('one', 'alice')).rejects.toThrow();
  ['team_members', 'api_keys', 'user_permissions', 'principal_permissions', 'principal_global_permissions', 'team_member_roles'].forEach((table) => {
    expect(sqlite.prepare(`SELECT COUNT(*) FROM ${table}`).values()[0]).toEqual([3]);
  });
  expect(emitted).not.toHaveBeenCalled();
});
