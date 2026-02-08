import fp from 'fastify-plugin'
import { Innertube, UniversalCache } from 'youtubei.js'

export interface YoutubePluginOptions {
  // Opsi plugin YouTube jika diperlukan nanti
}

async function getYoutubeVideoInfo(videoId: string) {
  const yt = await Innertube.create({
    cache: new UniversalCache(true),
  })
  const video = await yt.getInfo(videoId)
  return video
}

/**
 * Plugin YouTube: menyediakan getYoutubeVideoInfo sebagai decorator
 * untuk dipakai di route atau plugin lain.
 *
 * @see https://fastify.dev/docs/latest/Reference/Decorators/
 */
export default fp<YoutubePluginOptions>(async (fastify) => {
  fastify.decorate('getYoutubeVideoInfo', getYoutubeVideoInfo)
})

declare module 'fastify' {
  interface FastifyInstance {
    getYoutubeVideoInfo(videoId: string): ReturnType<typeof getYoutubeVideoInfo>
  }
}
