import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`users_permissions\` (
  	\`order\` integer NOT NULL,
  	\`parent_id\` integer NOT NULL,
  	\`value\` text,
  	\`id\` integer PRIMARY KEY NOT NULL,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`users_permissions_order_idx\` ON \`users_permissions\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`users_permissions_parent_idx\` ON \`users_permissions\` (\`parent_id\`);`)
  // D72 backfill: every existing account gets exactly what its role(s) could do before, so nobody
  // gains or loses access. Frozen copy of ROLE_PRESETS in src/access/roles.ts as of this migration.
  await db.run(sql`WITH preset(role, perm, ord) AS (VALUES
    ('owner', 'orders', 0),
    ('owner', 'labels', 1),
    ('owner', 'inquiries', 2),
    ('owner', 'reviews', 3),
    ('owner', 'sales', 4),
    ('owner', 'payments', 5),
    ('owner', 'catalog', 6),
    ('owner', 'stock', 7),
    ('owner', 'website', 8),
    ('owner', 'settings', 9),
    ('owner', 'rewards', 10),
    ('owner', 'system', 11),
    ('manager', 'orders', 0),
    ('manager', 'labels', 1),
    ('manager', 'inquiries', 2),
    ('manager', 'reviews', 3),
    ('manager', 'sales', 4),
    ('manager', 'payments', 5),
    ('manager', 'catalog', 6),
    ('manager', 'stock', 7),
    ('manager', 'website', 8),
    ('manager', 'settings', 9),
    ('manager', 'rewards', 10),
    ('manager', 'system', 11),
    ('fulfillment', 'orders', 0),
    ('fulfillment', 'labels', 1),
    ('fulfillment', 'inquiries', 2),
    ('fulfillment', 'reviews', 3),
    ('fulfillment', 'sales', 4)
  ),
  granted AS (SELECT DISTINCT r.parent_id, p.perm, p.ord FROM users_roles r JOIN preset p ON p.role = r.value)
  INSERT INTO users_permissions ("order", parent_id, value)
  SELECT ROW_NUMBER() OVER (PARTITION BY parent_id ORDER BY ord), parent_id, perm FROM granted;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP TABLE \`users_permissions\`;`)
}
