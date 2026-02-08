import fp from 'fastify-plugin'
import type { FastifyInstance } from 'fastify'
import axios from 'axios'

const POLL_INTERVAL_MS = 5 * 60 * 1000 // 5 menit (fallback: video PENDING yang tidak terproses job)
const VIZARD_API_URL =
  'https://elb-api.vizard.ai/hvizard-server-front/open-api/v1/project/create'

interface VizardCreateProjectResponse {
  code: number
  projectId?: number
  shareLink?: string
  errMsg?: string
}

/**
 * Ambil API key: dari tabel VidzardAPI dengan usedCount paling kecil (status ACTIVE).
 * Return apiKey + id agar bisa increment usedCount saat sukses.
 */
async function getVizardApiKey(
  fastify: FastifyInstance
): Promise<{ apiKey: string; vidzardAPIId: number } | null> {
  const fromDb = await fastify.prisma.vidzardAPI.findFirst({
    where: { status: 'ACTIVE' },
    orderBy: { usedCount: 'asc' },
  })
  if (fromDb?.apiKey) return { apiKey: fromDb.apiKey, vidzardAPIId: fromDb.id }
  const fromEnv = process.env.VIZARDAI_API_KEY
  if (fromEnv) return { apiKey: fromEnv, vidzardAPIId: -1 }
  return null
}

/**
 * Submit video ke Vizard API, lalu update YoutubeVideo dengan projectId dan status PROCESSING.
 * Pada error: update status ke FAILED dan log.
 */
export async function vizardSubmitVideo(
  fastify: FastifyInstance,
  videoId: string
): Promise<void> {
  const auth = await getVizardApiKey(fastify)
  if (!auth) {
    fastify.log.warn('[vizardSubmitVideo] tidak ada API key (VidzardAPI atau VIZARDAI_API_KEY)')
    return
  }

  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`
  const headers = {
    'Content-Type': 'application/json',
    VIZARDAI_API_KEY: auth.apiKey,
  }
  const payload = {
    lang: 'en',
    preferLength: [0],
    videoUrl,
    videoType: 2,
  }

  try {
    const res = await axios.post<VizardCreateProjectResponse>(
      VIZARD_API_URL,
      payload,
      { headers }
    )
    const data = res.data

    if (data.code !== 2000 || data.projectId == null) {
      fastify.log.warn(
        { videoId, code: data.code, errMsg: data.errMsg },
        '[vizardSubmitVideo] response tidak sukses'
      )
      await fastify.prisma.youtubeVideo.update({
        where: { videoId },
        data: { status: 'FAILED' },
      })
      return
    }

    await fastify.prisma.youtubeVideo.update({
      where: { videoId },
      data: {
        vizardProjectId: data.projectId,
        status: 'PROCESSING',
        ...(auth.vidzardAPIId > 0 ? { vidzardAPIId: auth.vidzardAPIId } : {}),
      },
    })

    if (auth.vidzardAPIId > 0) {
      await fastify.prisma.vidzardAPI.update({
        where: { id: auth.vidzardAPIId },
        data: { usedCount: { increment: 1 } },
      })
    }

  } catch (err) {
    fastify.log.error({ err, videoId }, '[vizardSubmitVideo] request gagal')
    await fastify.prisma.youtubeVideo.update({
      where: { videoId },
      data: { status: 'FAILED' },
    })
  }
}

/**
 * Plugin poller (fallback): setiap 5 menit cek YoutubeVideo PENDING yang belum
 * terproses oleh worker (mis. job gagal atau queue down), lalu submit ke Vizard.
 * Trigger utama: job downloadVideo dari route YouTube.
 */
export default fp(async (fastify) => {
  const runPoll = async (): Promise<void> => {
    try {
      const pending = await fastify.prisma.youtubeVideo.findMany({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
      })
      for (const video of pending) {
        await vizardSubmitVideo(fastify, video.videoId)
      }
    } catch (err) {
      fastify.log.error({ err }, '[youtube-poller] error saat polling')
    }
  }

  // Jalankan sekali saat startup (opsional, agar tidak tunggu 60 detik pertama)
  void runPoll()

  const intervalId = setInterval(runPoll, POLL_INTERVAL_MS)

  fastify.addHook('onClose', async () => {
    clearInterval(intervalId)
  })
})
