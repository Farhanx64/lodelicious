import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`orders\` ADD \`gift_card_to\` text;`)
  await db.run(sql`ALTER TABLE \`orders\` ADD \`gift_card_from\` text;`)
  await db.run(sql`ALTER TABLE \`orders\` ADD \`gift_card_message\` text;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`orders\` DROP COLUMN \`gift_card_to\`;`)
  await db.run(sql`ALTER TABLE \`orders\` DROP COLUMN \`gift_card_from\`;`)
  await db.run(sql`ALTER TABLE \`orders\` DROP COLUMN \`gift_card_message\`;`)
}
