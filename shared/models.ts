/**
 * Every AI the CRM can work with, and the words for it. Screens, errors and the server all take them from here.
 *
 * Routes (server/routes/models.ts), all under /api/ai. Topic of every change: 'ai'.
 *   GET    /models                          ModelsView
 *   PATCH  /models                          { smart?: ModelId | null, fast?: ModelId | null } -> ModelsView. Null goes back to choosing by itself.
 *   POST   /companies/:company/connect      ConnectInput -> ModelsView. One tiny call first, saved only when that works. Error code 'connect_failed'.
 *   POST   /companies/:company/signin       -> { url }. Where `signin` is 'browser'. The page comes back to the server, and the state changes by itself. For Claude `url` is null: Claude Code opens the page, and `login` says how it goes.
 *   DELETE /companies/claude/signin         -> ModelsView. Stops that.
 *   POST   /companies/:company/refresh      -> ModelsView. Reads the company's own list again.
 *   DELETE /companies/:company              -> ModelsView
 * "Test it" is the test every connection has: POST /api/connections/:company/test.
 *
 * Around them, what the screens go by:
 *   GET /api/connections       has `ai: { connected }` next to the others: any company at all.
 *   GET /api/connections/cards has a card for every company, `costs` with what it cost this month once connected.
 *   GET /api/ai/status         `connected` is any company, `spentThisMonthUsd` all of them together.
 *   POST /api/ai/chat, agents and AI steps take a ModelChoice as `model`. AiRun.model is the ModelId of what answered.
 *   Errors that come from a model carry ModelErrorData, so the screen can offer another one.
 */
export const COMPANIES = ['claude', 'openai', 'gemini', 'grok', 'openrouter', 'mistral', 'deepseek', 'groq', 'perplexity', 'ollama'] as const
export type CompanyKey = (typeof COMPANIES)[number]
export const isCompany = (key: unknown): key is CompanyKey => COMPANIES.includes(key as CompanyKey)

/** What a chat, an agent or a step can be told to use without naming a model. smart: the default. fast: the one for quick jobs. best: the strongest one of the company the default is from. */
export type ModelTier = 'fast' | 'smart' | 'best'
export const TIERS: readonly ModelTier[] = ['fast', 'smart', 'best']
/** The company, a slash, and the name the company itself uses: "claude/claude-sonnet-5-6", "openrouter/mistralai/some-model". */
export type ModelId = `${CompanyKey}/${string}`
/** What is saved on a chat, an agent and a step. What was saved before there was a choice of companies is a tier, and still means the same. */
export type ModelChoice = ModelTier | ModelId
export const isTier = (choice: unknown): choice is ModelTier => TIERS.includes(choice as ModelTier)
export const companyOf = (id: string): CompanyKey | null => { const key = id.split('/', 1)[0]; return id.includes('/') && isCompany(key) ? key : null }
export const isModelChoice = (v: unknown): v is ModelChoice => typeof v === 'string' && v.length <= 200 && (isTier(v) || (!!companyOf(v) && !/\s/.test(v) && !v.endsWith('/')))
/** What the company calls it. */
export const nameAt = (id: ModelId) => id.slice(id.indexOf('/') + 1)
/** `model` of a run is the whole id of what answered. Runs from before there was a choice of companies only have Claude's own name for it. */
export const ranOn = (model: string | null | undefined): ModelId | null => (!model ? null : companyOf(model) ? model as ModelId : model.startsWith('claude-') ? `claude/${model}` : null)
/** A name to read, made from the id. For models a company gives no better name for, and for ones that are gone from its list: "Sonnet 5.6", "GPT-6.2 Sol". */
export function plainName(id: ModelId): string {
  const words = nameAt(id).split('/').at(-1)!.replace(/^claude-|-20\d{6}$|:latest$/g, '').split(/[-_:\s]+/).filter(Boolean)
  return words.reduce((all, w, i) => {
    const number = /^\d{1,2}$/.test(w) && /^\d{1,2}$/.test(words[i - 1] ?? ''), word = /^(gpt|glm|oss)$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)
    return !all ? word : number ? `${all}.${w}` : /^(gpt|glm)$/i.test(words[i - 1]) ? `${all}-${word}` : `${all} ${word}`
  }, '')
}
/** The name by itself, where no company stands next to it. */
export const fullName = (id: ModelId, name = plainName(id)) => (companyOf(id) === 'claude' ? `Claude ${name}` : name)

export type Model = {
  id: ModelId
  company: CompanyKey
  /** Without the company: "Sonnet 5.6", "GPT-6.2 Sol". */
  name: string
  /** One of the well-known ones, shown first. The rest is found by searching or unfolding. */
  top: boolean
  /** What it is good for. Null: not known. */
  tier: ModelTier | null
  /** US dollars per million tokens. Null: not known. Both 0: free. */
  price: { input: number; output: number } | null
  can: { /** Look things up and change things in the CRM. */ tools: boolean; pictures: boolean; /** Looks at the pages of a PDF, so also at scans. Without this it gets the words in the PDF. */ pdf: boolean }
  /** How much it can take in at once, in tokens. Null: not known. */
  context: number | null
  /** The company takes it away on this day, "YYYY-MM-DD". */
  endsOn?: string | null
}

/** Why a company does not answer right now. */
export type AiProblem = { code: 'plan_limit' | 'credits' | 'signin' | 'key' | 'offline' | 'overloaded'; message: string; until: number | null }
export type ClaudeSignIn = 'here' | 'out' | 'missing'
/** Signing in to Claude Code from here. open: its page is, and waits for a yes. trying: that came, and it is being connected. */
export type ClaudeLogin = { state: 'open' } | { state: 'trying' } | { state: 'failed'; message: string }
/** The same by hand, in a terminal. */
export const CLAUDE_LOGIN = 'claude auth login'
export type CompanyState = {
  key: CompanyKey
  connected: boolean
  /** signin: your own plan there. key: pay per use. local: runs on this computer. */
  mode: 'signin' | 'key' | 'local' | null
  /** The last characters of the key. */
  keyHint: string | null
  /**
   * A way in without a key. here: one click, because this computer is signed in already. browser: a page of the company opens.
   * The others are only for Claude, whose sign-in is that of Claude Code. out: that is on this computer, with nobody signed in. missing: it is not
   * on this computer. looking: not known yet. Null for Claude: it did not say.
   */
  signin: 'browser' | ClaudeSignIn | 'looking' | null
  /** Claude only, once somebody started to sign in to Claude Code here. */
  login?: ClaudeLogin | null
  /** Ollama only: where it answers. */
  address: string | null
  problem: AiProblem | null
  /** What was billed for it this month. */
  spentThisMonthUsd: number
  /** When its list of models was read last. */
  listedAt: number | null
}
export type ModelsView = {
  /** All of them, in the order of COMPANIES. */
  companies: CompanyState[]
  /** Of the connected ones only, the best known first. A model that is still chosen somewhere but gone from the list is not in here. */
  models: Model[]
  /** What the three words stand for right now. Null: nothing is connected. */
  uses: Record<ModelTier, ModelId | null>
  /** What you picked yourself. Null: it goes by itself. */
  chosen: { smart: ModelId | null; fast: ModelId | null }
  listens: CompanyKey | null
}
export type ConnectInput = { mode: 'signin' } | { mode: 'key'; key: string } | { mode: 'local'; address?: string }
/** `data` of an error that comes from calling a model (codes not_connected, ai_limit, ai_busy, offline, ai_timeout, ai_failed, ai_refused, model_gone, model_closed, too_big). With nothing connected at all it is the word 'claude', which stands for any AI. */
export type ModelErrorData = { company: CompanyKey; model: ModelId | null; until?: number | null }

type Company = {
  /** What people call it. */
  name: string
  by: string
  /** One short line. */
  gives: string
  /** What it costs, in general. */
  costs: string
  /** Who sends the bill for a key, where there is more to say than that. */
  billed?: string
  /** Other words people search for. */
  words: string
  /** Folded away until it is connected. */
  more?: true
  /** Where a key is made. Null: it needs none. */
  keyUrl: string | null
  /** How a key looks, for the empty box. */
  keyLooks: string
  /** What to do, in a few words each. The first is done where credit is added, the second where keys are made. When that is one page, the first leads there. */
  steps: string[]
  /** Where credit is added. */
  billingUrl: string | null
  /** Good to know before you connect it. */
  note?: string
}
export const COMPANY: Record<CompanyKey, Company> = {
  claude: {
    name: 'Claude', by: 'Anthropic', gives: 'Anthropic\'s models, for writing, answers and agents.', costs: 'Your Claude plan, or pay per use', words: 'assistant sonnet opus haiku',
    billed: 'Billed by Anthropic for what you use. Needed when agents work all day or your plan\'s limits get in the way.',
    keyUrl: 'https://platform.claude.com/settings/keys', keyLooks: 'sk-ant-…', billingUrl: 'https://platform.claude.com/settings/billing',
    steps: ['Add a few dollars of credit', 'Make a key. If it asks where your code runs, pick "Somewhere else". Then copy it', 'Paste it here'],
  },
  openai: {
    name: 'ChatGPT', by: 'OpenAI', gives: 'OpenAI\'s models, for writing, answers and agents.', costs: 'Your ChatGPT plan, or pay per use', words: 'openai gpt',
    billed: 'Billed by OpenAI for what you use, apart from a ChatGPT plan.',
    keyUrl: 'https://platform.openai.com/api-keys', keyLooks: 'sk-…', billingUrl: 'https://platform.openai.com/settings/organization/billing',
    steps: ['Add at least $5 of credit', 'Make a secret key and copy it', 'Paste it here'],
  },
  gemini: {
    name: 'Gemini', by: 'Google', gives: 'Google\'s models, for writing, answers and agents.', costs: 'Pay per use', words: 'google ai studio',
    keyUrl: 'https://aistudio.google.com/apikey', keyLooks: 'Your Gemini API key', billingUrl: 'https://aistudio.google.com/apikey',
    steps: ['Sign in to Google AI Studio', 'Click "Set up billing" next to your key. It starts at $5', 'Copy the key and paste it here'],
    note: 'Set up billing for the key first. Without it Google may read what is sent and learn from it, and your contacts do not belong there.',
  },
  grok: {
    name: 'Grok', by: 'xAI', gives: 'xAI\'s models, for writing, answers and agents.', costs: 'Pay per use', words: 'xai',
    billed: 'Billed by xAI for what you use, apart from SuperGrok.',
    keyUrl: 'https://console.x.ai/team/default/api-keys', keyLooks: 'xai-…', billingUrl: 'https://console.x.ai/team/default/billing',
    steps: ['Add some credit', 'Make a key and copy it', 'Paste it here'],
  },
  openrouter: {
    name: 'OpenRouter', by: 'OpenRouter', gives: 'Hundreds of models from every company, with one key.', costs: 'Pay per use', words: 'llama qwen kimi glm many', more: true,
    billed: 'Paid from credit you add there. OpenRouter keeps a small part of what you add.',
    keyUrl: 'https://openrouter.ai/keys', keyLooks: 'sk-or-v1-…', billingUrl: 'https://openrouter.ai/settings/credits',
    steps: ['Add some credit', 'Make a key and copy it', 'Paste it here'],
  },
  mistral: {
    name: 'Mistral', by: 'Mistral AI', gives: 'Models from Europe, strong in many languages.', costs: 'Pay per use', words: 'le chat', more: true,
    keyUrl: 'https://console.mistral.ai/api-keys', keyLooks: 'Your Mistral API key', billingUrl: 'https://admin.mistral.ai/organization/billing',
    steps: ['Set up billing', 'Make a key and copy it', 'Paste it here'],
  },
  deepseek: {
    name: 'DeepSeek', by: 'DeepSeek', gives: 'Very cheap models that think things through.', costs: 'Pay per use', words: '', more: true,
    keyUrl: 'https://platform.deepseek.com/api_keys', keyLooks: 'sk-…', billingUrl: 'https://platform.deepseek.com/top_up',
    steps: ['Top up a few dollars', 'Make a key and copy it', 'Paste it here'],
    note: 'DeepSeek keeps what it is sent in China. Think about whether that is fine for your contacts.',
  },
  groq: {
    name: 'Groq', by: 'Groq', gives: 'Open models that answer fast. Not the same as Grok.', costs: 'Pay per use', words: 'llama gpt-oss qwen', more: true,
    keyUrl: 'https://console.groq.com/keys', keyLooks: 'gsk_…', billingUrl: 'https://console.groq.com/settings/billing/plans',
    steps: ['Choose the Developer plan', 'Make a key and copy it', 'Paste it here'],
    note: 'The free plan allows too little per minute for agents and longer questions. The Developer plan is pay per use.',
  },
  perplexity: {
    name: 'Perplexity', by: 'Perplexity', gives: 'Models from several companies in one account.', costs: 'Pay per use', words: 'sonar', more: true,
    billed: 'Billed by Perplexity for what you use, apart from Perplexity Pro.',
    keyUrl: 'https://console.perplexity.ai/project/keys', keyLooks: 'pplx-…', billingUrl: 'https://console.perplexity.ai/project/billing',
    steps: ['Add some credit', 'Make a key and copy it', 'Paste it here'],
    note: 'It answers from your CRM like the others. The web search Perplexity is known for is not part of this.',
  },
  ollama: {
    name: 'Ollama', by: 'Ollama', gives: 'Runs on this computer. Nothing you ask leaves it.', costs: 'Free', words: 'local offline private llama qwen gemma', more: true,
    keyUrl: null, keyLooks: '', billingUrl: null,
    steps: ['Install Ollama and open it', 'Download a model there that can use tools, such as qwen3', 'Come back and click Connect'],
    note: 'It needs a strong computer, with 16 GB of memory or more. Answers are slower and simpler than those of the big companies.',
  },
}
/** The entries of the topic "AI models" in shared/connections.ts. */
export const AI_CARDS = COMPANIES.map(key => ({ key, name: COMPANY[key].name, gives: COMPANY[key].gives, costs: COMPANY[key].costs, words: `ai models ${COMPANY[key].by} ${COMPANY[key].words}`.toLowerCase(), more: COMPANY[key].more ?? false }))

/** The plain line about a model. */
export const GOOD_FOR: Record<ModelTier, string> = { fast: 'Fast and cheap, for small jobs', smart: 'Right for almost everything', best: 'For hard work. Slower, and costs more' }

/** An ordinary question here: what it knows about your CRM and the tools go in, a few short paragraphs come out. In tokens. */
const ANSWER = { input: 10_000, output: 600 }
export const perAnswer = ({ input, output }: NonNullable<Model['price']>) => (input * ANSWER.input + output * ANSWER.output) / 1e6
/** "About 3¢ an answer". A guide for choosing. What was really used is on every run. */
export function priceWords(model: Pick<Model, 'price' | 'company'>, mode?: CompanyState['mode']): string {
  if (model.company === 'ollama' || mode === 'local') return 'Free'
  if (mode === 'signin') return `In your ${COMPANY[model.company].name} plan`
  if (!model.price) return 'Price not known yet'
  if (!model.price.input && !model.price.output) return 'Free'
  const cents = perAnswer(model.price) * 100
  return cents < 1 ? 'Under 1¢ an answer' : cents < 100 ? `About ${Math.round(cents)}¢ an answer` : `About $${(cents / 100).toFixed(2)} an answer`
}

/** These look at PNG, JPG and WebP. All the others can see a GIF too. */
export const NO_GIFS: readonly CompanyKey[] = ['gemini', 'grok', 'perplexity', 'ollama']

/** What a place needs from a model. tools: chats and agents, which look things up and change them. words: writing and reading only. */
export type ModelUse = 'tools' | 'words'
const SMALL = 32_000
/** Why it cannot be chosen there. Null: it can. */
export const unfit = (m: Pick<Model, 'can' | 'context'>, use: ModelUse): string | null =>
  use === 'tools' && !m.can.tools ? 'Cannot look things up or change anything here, so it only works for writing'
    : use === 'tools' && m.context !== null && m.context < 16_000 ? 'Takes in too little at once to work with your CRM'
      : null
/** What it cannot do here, said before it is chosen. */
export const limitsOf = (m: Pick<Model, 'can' | 'context'>): string[] => [
  ...(!m.can.tools ? ['Only writes. Cannot look things up or change anything'] : []),
  ...(!m.can.pictures ? ['Cannot see pictures or scans'] : !m.can.pdf ? ['Cannot read scanned PDFs'] : []),
  ...(m.context !== null && m.context < SMALL ? ['Loses track in long chats'] : []),
]
