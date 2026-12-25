import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`wishlist_items\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`member_id\` integer,
  	\`product_id\` integer,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`member_id\`) REFERENCES \`members\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`product_id\`) REFERENCES \`products\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`wishlist_items_member_idx\` ON \`wishlist_items\` (\`member_id\`);`)
  await db.run(sql`CREATE INDEX \`wishlist_items_product_idx\` ON \`wishlist_items\` (\`product_id\`);`)
  await db.run(sql`CREATE INDEX \`wishlist_items_updated_at_idx\` ON \`wishlist_items\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`wishlist_items_created_at_idx\` ON \`wishlist_items\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`member_product_idx\` ON \`wishlist_items\` (\`member_id\`,\`product_id\`);`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP TABLE \`wishlist_items\`;`)
}
