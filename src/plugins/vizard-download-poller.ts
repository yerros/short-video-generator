import fp from 'fastify-plugin'
import path from 'node:path'
import { refreshVideoUrlFromVizard } from '../lib/vizard-download'

const POLL_INTERVAL_MS = 60 * 1000 // 60 detik
const DOWNLOAD_BASE = process.env.DOWNLOAD_BASE_PATH ?? path.join(process.cwd(), 'downloads')

/**
 * Poller: setiap 60 detik
 * 1. FAILED → query Vizard untuk videoUrl baru, set PENDING (retry); worker akan ambil job download.
 * 2. PENDING → tambah job downloadVizardVideo ke queue (worker yang download); jobId dedupe.
 */
export default fp(async (fastify) => {
  const runPoll = async (): Promise<void> => {
    try {
      // 1. FAILED: query ulang Vizard untuk videoUrl baru, lalu set PENDING agar worker retry download
      const failed = await fastify.prisma.vizardVideo.findMany({
        where: { downloadStatus: 'FAILED' },
        orderBy: { updatedAt: 'asc' },
        include: { vidzardAPI: true },
      })
      for (const row of failed) {
        const ok = await refreshVideoUrlFromVizard(fastify, {
          id: row.id,
          projectId: row.projectId,
          videoId: row.videoId,
          vidzardAPI: row.vidzardAPI,
        })
        if (!ok) {
          fastify.log.warn(
            { vizardVideoId: row.id, projectId: row.projectId },
            '[vizard-download-poller] FAILED: query URL gagal, cek lagi nanti'
          )
        }
      }

      // 2. PENDING: tambah job ke queue (worker yang download); jobId mencegah duplikat
      const pending = await fastify.prisma.vizardVideo.findMany({
        where: { downloadStatus: 'PENDING' },
        orderBy: { createdAt: 'asc' },
      })
      for (const row of pending) {
        try {
          await fastify.queue.add(
            'downloadVizardVideo',
            { vizardVideoId: row.id },
            { jobId: `download-vizard-${row.id}` }
          )
        } catch (err: unknown) {
          // Job dengan jobId yang sama sudah ada di queue (mis. dari vizard-query-poller), skip
          const msg = err instanceof Error ? err.message : String(err)
          if (!msg.includes('already exists') && !msg.includes('duplicate')) {
            fastify.log.warn({ err, vizardVideoId: row.id }, '[vizard-download-poller] add job gagal')
          }
        }
      }
    } catch (err) {
      fastify.log.error({ err }, '[vizard-download-poller] error saat polling')
    }
  }

  void runPoll()
  const intervalId = setInterval(runPoll, POLL_INTERVAL_MS)

  fastify.decorate('downloadBasePath', DOWNLOAD_BASE)
  fastify.addHook('onClose', async () => {
    clearInterval(intervalId)
  })
})

declare module 'fastify' {
  interface FastifyInstance {
    downloadBasePath: string
  }
}
