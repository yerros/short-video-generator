import { FastifyPluginAsync } from 'fastify'
import { createReadStream } from 'node:fs'
import path from 'node:path'

const youtube: FastifyPluginAsync = async (fastify, opts): Promise<void> => {
    fastify.get('/video/:id', async function (request, reply) {
        const { id } = request.params as { id: string }
        try {
            const videoInfo = await fastify.getYoutubeVideoInfo(id)

            // chech in database if video already exists
            const existingVideo = await fastify.prisma.youtubeVideo.findUnique({
                where: {
                    videoId: id,
                },
            })
            if (existingVideo) {
                return existingVideo
            }
            //   save to database
            await fastify.prisma.youtubeVideo.create({
                data: {
                    videoId: id,
                    title: videoInfo.basic_info.title,
                    status: 'PENDING',
                },
            })

            // Add job ke queue (worker submit ke Vizard); jobId mencegah duplikat
            await fastify.queue.add(
                'downloadVideo',
                { videoId: id },
                { jobId: `download-video-${id}` }
            )
            return { message: 'Video added to queue' }
        } catch (error) {
            reply.status(500).send({ error: 'Failed to fetch video info' })
        }
    })
    fastify.get('/video/:id/status', async function (request, reply) {
        const { id } = request.params as { id: string }
        const video = await fastify.prisma.youtubeVideo.findUnique({
            where: {
                videoId: id,
            },
        })
        return video
    })
    fastify.post('/vizard/api', async function (request, reply) {
        const { name, apiKey } = request.body as { name: string, apiKey: string }

        //  check if api key already exists
        const existingApi = await fastify.prisma.vidzardAPI.findUnique({
            where: {
                apiKey,
            },
        })
        if (existingApi) {
            return { message: 'API key already exists' }
        }
        await fastify.prisma.vidzardAPI.create({
            data: {
                name,
                apiKey,
            },
        })
        return { message: 'API created successfully' }
    })
    fastify.get('/vizard/api', async function (request, reply) {
        const apis = await fastify.prisma.vidzardAPI.findMany()
        return apis
    })
    fastify.delete('/vizard/api/:id', async function (request, reply) {
        const { id } = request.params as { id: number }
        await fastify.prisma.vidzardAPI.delete({
            where: {
                id,
            },
        })
        return { message: 'API deleted successfully' }
    })

    // Download file lokal VizardVideo (harus sudah DOWNLOADED dan punya localPath)
    fastify.get('/vizard-video/:id/download', async function (request, reply) {
        const id = Number((request.params as { id: string }).id)
        if (Number.isNaN(id)) {
            return reply.status(400).send({ error: 'Invalid video id' })
        }
        const video = await fastify.prisma.vizardVideo.findUnique({
            where: { id },
        })
        if (!video || video.downloadStatus !== 'DOWNLOADED' || !video.localPath) {
            return reply.status(404).send({ error: 'Video not found or not downloaded yet' })
        }
        const absolutePath = path.join(process.cwd(), video.localPath)
        const stream = createReadStream(absolutePath)
        const filename = path.basename(video.localPath)
        reply.header('Content-Disposition', `attachment; filename="${filename}"`)
        return reply.send(stream)
    })

    // Putar video di browser (inline, untuk <video src="...">)
    fastify.get('/vizard-video/:id/watch', async function (request, reply) {
        const id = Number((request.params as { id: string }).id)
        if (Number.isNaN(id)) {
            return reply.status(400).send({ error: 'Invalid video id' })
        }
        const video = await fastify.prisma.vizardVideo.findUnique({
            where: { id },
        })
        if (!video || video.downloadStatus !== 'DOWNLOADED' || !video.localPath) {
            return reply.status(404).send({ error: 'Video not found or not downloaded yet' })
        }
        const absolutePath = path.join(process.cwd(), video.localPath)
        const stream = createReadStream(absolutePath)
        reply.header('Content-Type', 'video/mp4')
        reply.header('Content-Disposition', 'inline')
        reply.header('Accept-Ranges', 'bytes')
        return reply.send(stream)
    })
}



export default youtube
