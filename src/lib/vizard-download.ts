import type { FastifyInstance } from 'fastify'
import axios from 'axios'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

const DOWNLOAD_BASE = process.env.DOWNLOAD_BASE_PATH ?? path.join(process.cwd(), 'downloads')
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
}

interface VizardQueryProjectResponse {
  code: number
  videos?: VizardVideoItem[]
}

export async function getVizardApiKey(fastify: FastifyInstance): Promise<string | null> {
  const fromDb = await fastify.prisma.vidzardAPI.findFirst({
    where: { status: 'ACTIVE' },
    orderBy: { usedCount: 'asc' },
  })
  if (fromDb?.apiKey) return fromDb.apiKey
  return process.env.VIZARDAI_API_KEY ?? null
}

/**
 * Query project/query untuk ambil videoUrl terbaru; update VizardVideo.videoUrl jika ketemu.
 * Return true jika URL di-update (PENDING), false jika gagal.
 */
export async function refreshVideoUrlFromVizard(
  fastify: FastifyInstance,
  row: { id: number; projectId: number; videoId: string; vidzardAPI?: { apiKey: string } | null }
): Promise<boolean> {
  const apiKey = row.vidzardAPI?.apiKey ?? (await getVizardApiKey(fastify))
  if (!apiKey) {
    fastify.log.warn({ vizardVideoId: row.id }, '[vizard-download] refresh URL: tidak ada API key')
    return false
  }
  try {
    const res = await axios.get<VizardQueryProjectResponse>(
      `${VIZARD_QUERY_URL}/${row.projectId}`,
      { headers: { VIZARDAI_API_KEY: apiKey }, timeout: 15000 }
    )
    const data = res.data
    if (data.code !== 2000) {
      fastify.log.warn(
        { vizardVideoId: row.id, projectId: row.projectId, code: data.code },
        '[vizard-download] refresh URL: response code bukan 2000'
      )
      return false
    }
    if (!data.videos?.length) {
      fastify.log.warn(
        { vizardVideoId: row.id, projectId: row.projectId },
        '[vizard-download] refresh URL: videos kosong'
      )
      return false
    }
    const video = data.videos.find((v) => String(v.videoId) === String(row.videoId))
    if (!video?.videoUrl) {
      fastify.log.warn(
        { vizardVideoId: row.id, projectId: row.projectId, videoId: row.videoId },
        '[vizard-download] refresh URL: video tidak ketemu di response'
      )
      return false
    }
    await fastify.prisma.vizardVideo.update({
      where: { id: row.id },
      data: { videoUrl: video.videoUrl, downloadStatus: 'PENDING' },
    })
    return true
  } catch (err) {
    fastify.log.warn(
      { err, vizardVideoId: row.id, projectId: row.projectId },
      '[vizard-download] refresh URL: request gagal'
    )
    return false
  }
}

function getExtension(url: string): string {
  try {
    const u = new URL(url)
    const base = path.basename(u.pathname)
    const ext = path.extname(base)
    return ext && /^\.\w+$/.test(ext) ? ext : '.mp4'
  } catch {
    return '.mp4'
  }
}

/**
 * Download satu VizardVideo ke disk. Row harus PENDING atau DOWNLOADING (retry).
 * On success: set DOWNLOADED + localPath. On error: refresh URL atau set FAILED.
 */
export async function downloadOneVizardVideo(
  fastify: FastifyInstance,
  vizardVideoId: number
): Promise<void> {
  const row = await fastify.prisma.vizardVideo.findUnique({
    where: { id: vizardVideoId },
    include: { vidzardAPI: true },
  })
  if (!row) return
  if (row.downloadStatus === 'DOWNLOADED' && row.localPath) return

  const dir = path.join(DOWNLOAD_BASE, String(row.projectId))
  const ext = getExtension(row.videoUrl)
  const filename = `${row.videoId}${ext}`
  const filePath = path.join(dir, filename)
  const relativePath = path.join('downloads', String(row.projectId), filename)

  try {
    await fastify.prisma.vizardVideo.update({
      where: { id: row.id },
      data: { downloadStatus: 'DOWNLOADING' },
    })

    await mkdir(dir, { recursive: true })

    const res = await axios({
      method: 'GET',
      url: row.videoUrl,
      responseType: 'stream',
      timeout: 120_000,
    })

    const writer = createWriteStream(filePath)
    await pipeline(res.data, writer)

    await fastify.prisma.vizardVideo.update({
      where: { id: row.id },
      data: {
        downloadStatus: 'DOWNLOADED',
        localPath: relativePath,
      },
    })
  } catch (err) {
    fastify.log.error(
      { err, vizardVideoId: row.id, videoUrl: row.videoUrl },
      '[vizard-download] download gagal'
    )
    const urlUpdated = await refreshVideoUrlFromVizard(fastify, {
      id: row.id,
      projectId: row.projectId,
      videoId: row.videoId,
      vidzardAPI: row.vidzardAPI,
    })
    if (!urlUpdated) {
      await fastify.prisma.vizardVideo.update({
        where: { id: row.id },
        data: { downloadStatus: 'FAILED' },
      })
    }
  }
}
