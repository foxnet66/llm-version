globalThis.RADAR_SNAPSHOT = {
  date: '2026-12-12',
  target: { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
  sources: {
    official: {
      name: 'OpenAI API 模型目录',
      url: 'https://developers.openai.com/api/docs/models/all',
      flagship: { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' }
    },
    forecast: {
      name: 'LLM Countdown',
      url: 'https://llmcountdown.com/models/openai',
      start: '2026-12-20', date: '2027-01-22', end: '2027-03-15'
    },
    market: {
      name: 'Polymarket',
      url: 'https://polymarket.com/event/gpt-astra-6pt3-released-on-20261208',
      api: 'https://gamma-api.polymarket.com/events/slug/gpt-astra-6pt3-released-on-20261208'
    }
  },
  signals: [
    {
      type: 'community', source: 'Reddit · r/singularity', date: '12/11',
      title: '有爆料称 12 月 11 日发布',
      description: '社区转述 @icedritual 的当日发布预测，暂无公开目录记录佐证。',
      url: 'https://www.reddit.com/r/singularity/comments/1yi8b3r/63astra_today_from_the_leaker_who_called/'
    },
    {
      type: 'official', source: 'OpenAI · API 目录', date: '12/12',
      title: '公开目录仍列出 GPT-6.2 Astra',
      description: '目录旗舰型号为 GPT-6.2 Astra，未找到 GPT-6.3 Astra 条目。',
      url: 'https://developers.openai.com/api/docs/models/all'
    },
    {
      type: 'community', source: 'Reddit · r/codex', date: '12/10',
      title: '社区称在 Codex 企业列表看到新标识',
      description: '帖子提到企业权限项疑似出现 6.3 Astra。该说法尚未得到官方确认。',
      url: 'https://www.reddit.com/r/codex/comments/1yhag1f/gpt63_astra_reportedly_spotted_in_openais_codex/'
    },
    {
      type: 'forecast', source: 'LLM Countdown', date: '12/11',
      title: '节奏推算给出 1 月 22 日',
      description: '依据近期旗舰的发布时间间隔，估计窗口为 2026/12/20 至 2027/03/15。',
      url: 'https://llmcountdown.com/models/openai'
    },
    {
      type: 'forecast', source: 'Polymarket', date: '12/11',
      title: '预测市场列出多个 12 月合约',
      description: '合约跟踪 Astra 6.3 或后续版本。日期、报价和结算条件请以原页面为准。',
      url: 'https://polymarket.com/event/gpt-astra-6pt3-released-on-20261208'
    }
  ]
};
