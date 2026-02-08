import { FastifyPluginAsync } from 'fastify'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const admin: FastifyPluginAsync = async (fastify): Promise<void> => {
  fastify.get('/', async function (_request, reply) {
    const htmlPath = path.join(process.cwd(), 'public', 'admin.html')
    try {
      const html = readFileSync(htmlPath, 'utf-8')
      return reply.type('text/html').send(html)
    } catch (err) {
      fastify.log.warn({ err, htmlPath }, 'admin.html not found')
      return reply.status(404).send('Admin UI not found. Ensure public/admin.html exists.')
    }
  })

  fastify.get('/api/stats', async function (_request, reply) {
    const [youtubeByStatus, vizardByStatus, vidzardCount] = await Promise.all([
      fastify.prisma.youtubeVideo.groupBy({ by: ['status'], _count: true }),
      fastify.prisma.vizardVideo.groupBy({ by: ['downloadStatus'], _count: true }),
      fastify.prisma.vidzardAPI.count(),
    ])
    return reply.send({
      youtubeByStatus: Object.fromEntries(youtubeByStatus.map((s) => [s.status, s._count])),
      vizardByStatus: Object.fromEntries(vizardByStatus.map((s) => [s.downloadStatus, s._count])),
      vidzardApiCount: vidzardCount,
    })
  })

  /** Extract YouTube video ID from URL or return as-is if already an ID (11 chars). */
  function extractVideoId(input: string): string | null {
    const trimmed = (input || '').trim()
    if (!trimmed) return null
    try {
      if (trimmed.includes('youtube.com') || trimmed.includes('youtu.be')) {
        const u = new URL(trimmed.startsWith('http') ? trimmed : 'https://' + trimmed)
        if (u.hostname === 'youtu.be') return u.pathname.slice(1).split('?')[0] || null
        return u.searchParams.get('v')
      }
      if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed
      return null
    } catch {
      return null
    }
  }

  fastify.post<{ Body: { url?: string; videoId?: string } }>('/api/add-video', async function (request, reply) {
    const body = request.body || {}
    const raw = body.url ?? body.videoId ?? ''
    const videoId = extractVideoId(raw)
    if (!videoId) {
      return reply.status(400).send({ error: 'Invalid YouTube URL or video ID' })
    }
    try {
      const existingVideo = await fastify.prisma.youtubeVideo.findUnique({
        where: { videoId },
      })
      if (existingVideo) {
        return reply.send({ message: 'Video already exists', videoId })
      }
      const videoInfo = await fastify.getYoutubeVideoInfo(videoId)
      await fastify.prisma.youtubeVideo.create({
        data: {
          videoId,
          title: videoInfo.basic_info.title,
          status: 'PENDING',
        },
      })
      await fastify.queue.add(
        'downloadVideo',
        { videoId },
        { jobId: `download-video-${videoId}` }
      )
      return reply.send({ message: 'Video added to queue', videoId })
    } catch (err) {
      fastify.log.error({ err, videoId }, 'add-video failed')
      return reply.status(500).send({ error: 'Failed to add video' })
    }
  })

  fastify.post<{ Body: { id?: number } }>('/api/resubmit-video', async function (request, reply) {
    const id = Number((request.body || {}).id)
    if (Number.isNaN(id) || id < 1) {
      return reply.status(400).send({ error: 'Invalid video id' })
    }
    const row = await fastify.prisma.youtubeVideo.findUnique({
      where: { id },
    })
    if (!row) {
      return reply.status(404).send({ error: 'Video not found' })
    }
    try {
      await fastify.prisma.vizardVideo.deleteMany({
        where: { youtubeVideoId: id },
      })
      await fastify.prisma.youtubeVideo.update({
        where: { id },
        data: {
          status: 'PENDING',
          vizardProjectId: null,
          vidzardAPIId: null,
        },
      })
      await fastify.queue.add(
        'downloadVideo',
        { videoId: row.videoId },
        { jobId: `download-video-${row.videoId}` }
      )
      return reply.send({ message: 'Video queued for resubmit', videoId: row.videoId })
    } catch (err) {
      fastify.log.error({ err, id }, 'resubmit-video failed')
      return reply.status(500).send({ error: 'Failed to resubmit video' })
    }
  })

  fastify.get<{ Querystring: { page?: string; limit?: string } }>('/api/youtube-videos', async function (request, reply) {
    const page = Math.max(1, parseInt(request.query.page || '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(request.query.limit || '20', 10) || 20))
    const skip = (page - 1) * limit
    const [list, total] = await Promise.all([
      fastify.prisma.youtubeVideo.findMany({
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { vizardVideos: true } } },
        skip,
        take: limit,
      }),
      fastify.prisma.youtubeVideo.count(),
    ])
    return reply.send({
      items: list,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    })
  })

  fastify.get<{ Querystring: { page?: string; limit?: string } }>('/api/vidzard-apis', async function (request, reply) {
    const page = Math.max(1, parseInt(request.query.page || '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(request.query.limit || '20', 10) || 20))
    const skip = (page - 1) * limit
    const [list, total] = await Promise.all([
      fastify.prisma.vidzardAPI.findMany({
        orderBy: { id: 'asc' },
        skip,
        take: limit,
      }),
      fastify.prisma.vidzardAPI.count(),
    ])
    const items = list.map((a) => ({ ...a, apiKey: a.apiKey ? `${a.apiKey.slice(0, 8)}...` : '' }))
    return reply.send({
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    })
  })

  fastify.post<{ Body: { name?: string; apiKey?: string } }>('/api/vidzard-apis', async function (request, reply) {
    const body = request.body || {}
    const name = (body.name || '').trim()
    const apiKey = (body.apiKey || '').trim()
    if (!name || !apiKey) {
      return reply.status(400).send({ error: 'Name and apiKey are required' })
    }
    const existing = await fastify.prisma.vidzardAPI.findUnique({ where: { apiKey } })
    if (existing) {
      return reply.status(400).send({ error: 'API key already exists' })
    }
    const created = await fastify.prisma.vidzardAPI.create({
      data: { name, apiKey },
    })
    return reply.send({ ...created, apiKey: `${created.apiKey.slice(0, 8)}...` })
  })

  fastify.get<{ Params: { id: string } }>('/api/vidzard-apis/:id', async function (request, reply) {
    const id = Number(request.params.id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    const row = await fastify.prisma.vidzardAPI.findUnique({ where: { id } })
    if (!row) return reply.status(404).send({ error: 'Not found' })
    return reply.send({ ...row, apiKey: row.apiKey ? `${row.apiKey.slice(0, 8)}...` : '' })
  })

  fastify.patch<{ Params: { id: string }; Body: { name?: string; status?: string } }>('/api/vidzard-apis/:id', async function (request, reply) {
    const id = Number(request.params.id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    const body = request.body || {}
    const data: { name?: string; status?: 'ACTIVE' | 'INACTIVE' } = {}
    if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim()
    if (body.status === 'ACTIVE' || body.status === 'INACTIVE') data.status = body.status
    if (Object.keys(data).length === 0) {
      return reply.status(400).send({ error: 'No valid fields to update' })
    }
    const row = await fastify.prisma.vidzardAPI.update({
      where: { id },
      data,
    })
    return reply.send({ ...row, apiKey: row.apiKey ? `${row.apiKey.slice(0, 8)}...` : '' })
  })

  fastify.delete<{ Params: { id: string } }>('/api/vidzard-apis/:id', async function (request, reply) {
    const id = Number(request.params.id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    await fastify.prisma.vidzardAPI.delete({ where: { id } })
    return reply.send({ message: 'Deleted' })
  })

  fastify.delete<{ Params: { id: string } }>('/api/youtube-videos/:id', async function (request, reply) {
    const id = Number(request.params.id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    await fastify.prisma.vizardVideo.deleteMany({ where: { youtubeVideoId: id } })
    await fastify.prisma.youtubeVideo.delete({ where: { id } })
    return reply.send({ message: 'Deleted' })
  })

  fastify.patch<{ Params: { id: string }; Body: { title?: string } }>('/api/youtube-videos/:id', async function (request, reply) {
    const id = Number(request.params.id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    const body = request.body || {}
    const title = typeof body.title === 'string' ? body.title.trim() : undefined
    if (title === undefined) return reply.status(400).send({ error: 'title is required' })
    const row = await fastify.prisma.youtubeVideo.update({
      where: { id },
      data: { title: title || null },
    })
    return reply.send(row)
  })

  fastify.get<{ Params: { id: string } }>('/api/vizard-videos/:id', async function (request, reply) {
    const id = Number(request.params.id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    const row = await fastify.prisma.vizardVideo.findUnique({
      where: { id },
      select: {
        id: true,
        videoId: true,
        projectId: true,
        title: true,
        videoMsDuration: true,
        viralScore: true,
        viralReason: true,
        transcript: true,
        downloadStatus: true,
        localPath: true,
        createdAt: true,
        youtubeVideoId: true,
      },
    })
    if (!row) return reply.status(404).send({ error: 'Not found' })
    return reply.send(row)
  })

  fastify.delete<{ Params: { id: string } }>('/api/vizard-videos/:id', async function (request, reply) {
    const id = Number(request.params.id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    await fastify.prisma.vizardVideo.delete({ where: { id } })
    return reply.send({ message: 'Deleted' })
  })

  fastify.get<{ Querystring: { page?: string; limit?: string } }>('/api/vizard-videos', async function (request, reply) {
    const page = Math.max(1, parseInt(request.query.page || '1', 10) || 1)
    const limit = Math.min(100, Math.max(1, parseInt(request.query.limit || '20', 10) || 20))
    const skip = (page - 1) * limit
    const select = {
      id: true,
      videoId: true,
      projectId: true,
      title: true,
      videoMsDuration: true,
      viralScore: true,
      downloadStatus: true,
      localPath: true,
      createdAt: true,
      youtubeVideoId: true,
    }
    const [list, total] = await Promise.all([
      fastify.prisma.vizardVideo.findMany({
        orderBy: { createdAt: 'desc' },
        select,
        skip,
        take: limit,
      }),
      fastify.prisma.vizardVideo.count(),
    ])
    return reply.send({
      items: list,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    })
  })

  fastify.get('/video/:id', async function (request, reply) {
    const id = Number((request.params as { id: string }).id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    const htmlPath = path.join(process.cwd(), 'public', 'admin-video.html')
    try {
      const html = readFileSync(htmlPath, 'utf-8')
      return reply.type('text/html').send(html)
    } catch (err) {
      fastify.log.warn({ err, htmlPath }, 'admin-video.html not found')
      return reply.status(404).send('Detail page not found.')
    }
  })

  fastify.get('/api/youtube-videos/:id', async function (request, reply) {
    const id = Number((request.params as { id: string }).id)
    if (Number.isNaN(id)) return reply.status(400).send({ error: 'Invalid id' })
    const video = await fastify.prisma.youtubeVideo.findUnique({
      where: { id },
      include: {
        vizardVideos: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            videoId: true,
            projectId: true,
            title: true,
            videoMsDuration: true,
            viralScore: true,
            viralReason: true,
            downloadStatus: true,
            localPath: true,
            createdAt: true,
          },
        },
      },
    })
    if (!video) return reply.status(404).send({ error: 'Not found' })
    return reply.send(video)
  })
}

export default admin
