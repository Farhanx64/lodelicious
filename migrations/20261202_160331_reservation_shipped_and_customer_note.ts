import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`orders\` ADD \`customer_message\` text;`)
  await db.run(sql`ALTER TABLE \`reservations\` ADD \`tracking_carrier\` text;`)
  await db.run(sql`ALTER TABLE \`reservations\` ADD \`tracking_number\` text;`)
  await db.run(sql`ALTER TABLE \`reservations\` ADD \`customer_message\` text;`)
  await db.run(sql`ALTER TABLE \`reservations\` ADD \`emails_shipped_sent_at\` text;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`orders\` DROP COLUMN \`customer_message\`;`)
  await db.run(sql`ALTER TABLE \`reservations\` DROP COLUMN \`tracking_carrier\`;`)
  await db.run(sql`ALTER TABLE \`reservations\` DROP COLUMN \`tracking_number\`;`)
  await db.run(sql`ALTER TABLE \`reservations\` DROP COLUMN \`customer_message\`;`)
  await db.run(sql`ALTER TABLE \`reservations\` DROP COLUMN \`emails_shipped_sent_at\`;`)
}
