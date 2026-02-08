import fp from 'fastify-plugin'
import type { FastifyInstance } from 'fastify'
import axios from 'axios'

const POLL_INTERVAL_MS = 5 * 60 * 1000 // 5 menit
const VIZARD_QUERY_URL =
  'https://elb-api.vizard.ai/hvizard-server-front/open-api/v1/project/query'

interface VizardVideoItem {
  videoId: number
  videoUrl: string
  videoMsDuration: number
  title: string
  transcript: string
  viralScore: string
  viralReason: string
  relatedTopic?: string
  clipEditorUrl?: string
}

interface VizardQueryProjectResponse {
  code: number
  shareLink?: string
  videos?: VizardVideoItem[]
  projectId?: number
  projectName?: string
}

/**
 * Fallback: ambil API key dari VidzardAPI (usedCount terkecil) jika YoutubeVideo tidak punya vidzardAPIId.
 */
async function getFallbackVizardApiKey(
  fastify: FastifyInstance
): Promise<{ apiKey: string; vidzardAPIId: number | null } | null> {
  const fromDb = await fastify.prisma.vidzardAPI.findFirst({
    where: { status: 'ACTIVE' },
    orderBy: { usedCount: 'asc' },
  })
  if (fromDb?.apiKey) return { apiKey: fromDb.apiKey, vidzardAPIId: fromDb.id }
  const fromEnv = process.env.VIZARDAI_API_KEY
  if (fromEnv) return { apiKey: fromEnv, vidzardAPIId: null }
  return null
}

/**
 * Poller: setiap 5 menit cek YoutubeVideo dengan status PROCESSING dan vizardProjectId.
 * Pakai API key dari relasi YoutubeVideo.vidzardAPI (yang dipakai saat submit).
 * GET project/query/{projectId}; jika sukses (code 2000), simpan videos ke VizardVideo
 * dan update YoutubeVideo status ke COMPLETED.
 */
export default fp(async (fastify) => {
  const runPoll = async (): Promise<void> => {
    try {
      const processing = await fastify.prisma.youtubeVideo.findMany({
        where: {
          status: 'PROCESSING',
          vizardProjectId: { not: null },
        },
        orderBy: { updatedAt: 'asc' },
        include: {
          vidzardAPI: true,
          _count: { select: { vizardVideos: true } },
        },
      })

      for (const row of processing) {
        const projectId = row.vizardProjectId
        if (projectId == null) continue

        const apiKey = row.vidzardAPI?.apiKey ?? (await getFallbackVizardApiKey(fastify))?.apiKey
        if (!apiKey) {
          fastify.log.warn({ youtubeVideoId: row.id }, '[vizard-query-poller] tidak ada API key untuk project, skip')
          continue
        }

        try {
          const res = await axios.get<VizardQueryProjectResponse>(
            `${VIZARD_QUERY_URL}/${projectId}`,
            {
              headers: { VIZARDAI_API_KEY: apiKey },
            }
          )
          const data = res.data

          if (data.code !== 2000) continue

          const videos = data.videos ?? []
          if (videos.length === 0) continue

          // Hindari duplikasi: jika sudah pernah simpan, hanya update status (tidak increment usedCount)
          if (row._count.vizardVideos > 0) {
            await fastify.prisma.youtubeVideo.update({
              where: { id: row.id },
              data: { status: 'COMPLETED' },
            })
            continue
          }

          for (const v of videos) {
            const created = await fastify.prisma.vizardVideo.create({
              data: {
                videoId: String(v.videoId),
                projectId: projectId,
                videoUrl: v.videoUrl,
                videoMsDuration: v.videoMsDuration,
                title: v.title,
                transcript: v.transcript,
                viralScore: v.viralScore,
                viralReason: v.viralReason,
                youtubeVideoId: row.id,
                vidzardAPIId: row.vidzardAPIId,
              },
            })
            await fastify.queue.add(
              'downloadVizardVideo',
              { vizardVideoId: created.id },
              { jobId: `download-vizard-${created.id}` }
            )
          }

          await fastify.prisma.youtubeVideo.update({
            where: { id: row.id },
            data: { status: 'COMPLETED' },
          })
        } catch (err) {
          fastify.log.warn({ err, projectId }, '[vizard-query-poller] query failed')
        }
      }
    } catch (err) {
      fastify.log.error({ err }, '[vizard-query-poller] error saat polling')
    }
  }

  void runPoll()
  const intervalId = setInterval(runPoll, POLL_INTERVAL_MS)

  fastify.addHook('onClose', async () => {
    clearInterval(intervalId)
  })
})
