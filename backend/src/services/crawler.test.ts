import test from 'node:test'
import assert from 'node:assert/strict'
import axios, { type InternalAxiosRequestConfig } from 'axios'
import sourcePolicyService from './sourcePolicy.js'
import crawlerService from './crawler.js'

const basePolicy: any = {
  reliabilityMode: 'strict',
  twitterThresholds: {
    minLikes: 0,
    minReposts: 0,
    minReplies: 0,
    minFollowers: 0,
    allowReplies: false,
    allowQuotes: true
  }
}

test('twitter filter should reject likely reply text when replies are not allowed', () => {
  const article: any = {
    title: '@someone I totally agree with this',
    content: '@someone I totally agree with this',
    qualitySignals: {
      likes: 200,
      reposts: 50,
      replies: 10,
      followers: 5000,
      isReply: false,
      isQuote: false,
      isRetweet: false
    }
  }

  // @ts-expect-error test private method access through runtime object
  const pass = crawlerService.passesTwitterThresholds(article, basePolicy)
  assert.equal(pass, false)
})

test('twitter filter should reject low-engagement tweets in strict mode even if custom thresholds are zero', () => {
  const article: any = {
    title: 'Random thought about AI',
    content: 'Random thought about AI',
    qualitySignals: {
      likes: 1,
      reposts: 0,
      replies: 0,
      followers: 120,
      isReply: false,
      isQuote: false,
      isRetweet: false
    }
  }

  // @ts-expect-error test private method access through runtime object
  const pass = crawlerService.passesTwitterThresholds(article, basePolicy)
  assert.equal(pass, false)
})

test('twitter filter should reject retweets', () => {
  const article: any = {
    title: 'Important AI news',
    content: 'Important AI news',
    qualitySignals: {
      likes: 100,
      reposts: 80,
      replies: 20,
      followers: 50000,
      isReply: false,
      isQuote: false,
      isRetweet: true
    }
  }

  // @ts-expect-error test private method access through runtime object
  const pass = crawlerService.passesTwitterThresholds(article, basePolicy)
  assert.equal(pass, false)
})

test('only scheduled X searches can use the optional provider', async (t) => {
  const previous = process.env
  const adapter = axios.defaults.adapter
  t.after(() => {
    process.env = previous
    axios.defaults.adapter = adapter
  })
  process.env = {
    ENABLE_TWITTER: 'true',
    TWITTER_SEARCH_PROVIDER: 'blipbird',
    TWITTERAPI_IO_KEY: 'old-test-key'
  }
  const policy = structuredClone(sourcePolicyService.getDefaultPolicy())
  policy.sources = { google: false, bing: false, duckduckgo: false, hackernews: false, twitter: true }
  policy.twitterThresholds.allowQuotes = false
  t.mock.method(sourcePolicyService, 'getPolicy', async () => policy)
  const calls: InternalAxiosRequestConfig[] = []
  const tweet = {
    text: 'A detailed update on the latest AI and open source model releases',
    likeCount: 80, retweetCount: 25, replyCount: 15, author: { followers: 3500, userName: 'alice' },
    createdAt: new Date().toUTCString()
  }
  const tweets = [{}, { isReply: true }, { isQuote: true }, { isRetweet: true }]
    .map((flags, i) => ({ ...tweet, ...flags, id: String(i + 1), url: `https://x.com/alice/status/${i + 1}` }))
  let data: unknown = { status: 'success', tweets, has_next_page: true, next_cursor: 'unused' }
  axios.defaults.adapter = async config => {
    calls.push(config)
    if (data instanceof Error) throw data
    return { config, status: 200, statusText: 'OK', headers: {}, data }
  }
  const run = () => crawlerService.crawlAll(['AI', 'open source'], 'scheduled')

  await run() // no new key, even with a legacy key present
  process.env.BLIPBIRD_API_KEY = 'new-test-key'
  await crawlerService.crawlAll(['AI'])
  policy.sources.twitter = false
  await run()
  policy.sources.twitter = true
  policy.sourceQuota.twitter = 0
  await run()
  policy.sourceQuota.twitter = 5
  process.env.ENABLE_TWITTER = 'false'
  await run()
  process.env.ENABLE_TWITTER = 'true'
  process.env.TWITTER_SEARCH_PROVIDER = 'typo'
  await run()
  assert.equal(calls.length, 0)

  process.env.TWITTER_SEARCH_PROVIDER = 'blipbird'
  assert.deepEqual((await run()).map(a => a.url), [tweets[0].url])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.blipbird.com/twitter/tweet/advanced_search')
  assert.equal(calls[0].headers.get('x-api-key'), 'new-test-key')
  assert.equal(calls[0].maxRedirects, 0)
  assert.deepEqual(calls[0].params, { query: '"AI" OR "open source"', queryType: 'Latest' })

  for (data of [{ status: 'error', tweets }, { status: 'success', tweets: [] }, {}, new Error('timeout')]) {
    const before: number = calls.length
    assert.deepEqual(await run(), [])
    assert.equal(calls.length, before + 1)
    assert.equal(calls[before].url, calls[0].url)
  }

  delete process.env.TWITTER_SEARCH_PROVIDER
  data = { tweets }
  await crawlerService.crawlAll(['AI'])
  assert.equal(calls[5].url, 'https://api.twitterapi.io/twitter/tweet/advanced_search')
  assert.equal(calls[5].headers.get('x-api-key'), 'old-test-key')
})
