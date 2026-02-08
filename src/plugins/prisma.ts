import fp from 'fastify-plugin'
import fastifyPrisma from '@joggr/fastify-prisma'
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client'
import 'dotenv/config'

export interface PrismaPluginOptions {
  // Opsi tambahan jika diperlukan nanti

}

const adapter = new PrismaMariaDb({
  host: process.env.DATABASE_HOST,
  user: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
  database: process.env.DATABASE_NAME,
  connectionLimit: 5
});

/**
 * Plugin Prisma: membagikan PrismaClient yang sama ke seluruh server
 * via decorator fastify.prisma.
 *
 * @see https://github.com/joggrdocs/fastify-prisma
 */
export default fp<PrismaPluginOptions>(async (fastify) => {
  const client = new PrismaClient({
    adapter,
  })
  await fastify.register(fastifyPrisma, { client })
})

declare module 'fastify' {
  interface FastifyInstance {
    prisma: PrismaClient
  }
}
