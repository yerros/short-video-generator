import fp from 'fastify-plugin'
import { createBullBoard } from '@bull-board/api'
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter'
import { FastifyAdapter } from '@bull-board/fastify'
import { Queue, Worker } from 'bullmq'
import type { Job } from 'bullmq'
import { vizardSubmitVideo } from './youtube-poller'
import { downloadOneVizardVideo } from '../lib/vizard-download'

export interface BullBoardPluginOptions {
  /** Base path untuk UI dashboard (default: '/ui') */
  basePath?: string
  /** Nama queue (default: 'default') */
  queueName?: string
  /** Redis connection - override dari env REDIS_HOST, REDIS_PORT, REDIS_PASS */
  redis?: {
    host?: string
    port?: number
    password?: string
    tls?: boolean
  }
}

const defaultRedis = {
  host: process.env.REDIS_HOST ?? 'localhost',
  port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASS ?? '',
  tls: false,
}

/**
 * Plugin Bull Board: dashboard UI untuk monitor queue BullMQ.
 * Mendaftarkan route di basePath (default /ui) dan mendekorasi fastify
 * dengan queue agar route lain bisa menambah job.
 *
 * @see https://github.com/felixmosh/bull-board
 */
export default fp<BullBoardPluginOptions>(async (fastify, opts) => {
  const basePath = opts.basePath ?? '/ui'
  const queueName = opts.queueName ?? 'default'
  const redis = { ...defaultRedis, ...opts.redis }
  const connection = {
    host: redis.host,
    port: redis.port,
    password: redis.password || undefined,
    ...(redis.tls ? { tls: {} } : {}),
  }

  type JobData =
    | { name: 'downloadVideo'; videoId: string }
    | { name: 'downloadVizardVideo'; vizardVideoId: number }

  const queue = new Queue(queueName, { connection })

  const worker = new Worker<JobData>(
    queueName,
    async (job: Job<JobData>) => {
      const name = job.name

      if (name === 'downloadVideo') {
        const { videoId } = job.data as { videoId: string }
        await job.updateProgress(10)
        await vizardSubmitVideo(fastify, videoId)
        await job.updateProgress(100)
        return { jobId: job.id, completed: true, action: 'submitVizard' }
      }

      if (name === 'downloadVizardVideo') {
        const { vizardVideoId } = job.data as { vizardVideoId: number }
        await job.updateProgress(10)
        await downloadOneVizardVideo(fastify, vizardVideoId)
        await job.updateProgress(100)
        return { jobId: job.id, completed: true, action: 'downloadVizard' }
      }

      fastify.log.warn({ jobId: job.id, name }, 'Unknown job name, skip')
      return { jobId: job.id, completed: true }
    },
    { connection }
  )

  worker.on('failed', (job, err) => {
    fastify.log.error({ jobId: job?.id, err }, 'Job failed')
  })

  const serverAdapter = new FastifyAdapter()
  createBullBoard({
    queues: [new BullMQAdapter(queue)],
    serverAdapter,
  })
  serverAdapter.setBasePath(basePath)
  await fastify.register(serverAdapter.registerPlugin(), { prefix: basePath })

  fastify.decorate('queue', queue)
  fastify.addHook('onClose', async () => {
    await worker.close()
    await queue.close()
  })

})

declare module 'fastify' {
  interface FastifyInstance {
    queue: Queue
  }
}
