const INTENT_HINTS = [
  {
    names: ['get_weather'],
    terms: ['weather', 'temperature', 'rain', 'sun', 'hava', 'temperatur', 'yagis']
  },
  {
    names: ['get_currency', 'convert_currency'],
    terms: ['currency', 'exchange', 'rate', 'usd', 'eur', 'try', 'azn', 'dollar', 'manat', 'mezene']
  },
  {
    names: ['get_news', 'search_web', 'deep_research'],
    terms: ['news', 'headline', 'current', 'latest', 'xeber', 'son', 'gundem']
  },
  {
    names: ['search_web', 'deep_research', 'fetch_url', 'read_webpage'],
    terms: [
      'search',
      'google',
      'verify',
      'check',
      'internet',
      'url',
      'webpage',
      'axtar',
      'yoxla',
      'arasdir'
    ]
  },
  {
    names: ['send_image', 'generate_image'],
    terms: ['image', 'photo', 'picture', 'draw', 'generate', 'sekil', 'foto']
  },
  {
    names: ['send_file'],
    terms: ['file', 'document', 'pdf', 'csv', 'txt', 'json', 'fayl']
  },
  {
    names: ['send_voice'],
    terms: ['voice', 'audio', 'speak', 'read aloud', 'ses', 'danis', 'oxu']
  },
  {
    names: ['get_chat_history'],
    terms: ['history', 'previous', 'earlier', 'said', 'sent', 'chat', 'evvel', 'demis', 'atmis']
  },
  {
    names: ['save_memory', 'search_memory', 'get_memory', 'update_memory', 'delete_memory'],
    terms: ['remember', 'memory', 'forget', 'preference', 'yadda', 'unut']
  },
  {
    names: [
      'create_scheduled_message',
      'create_scheduled_task',
      'create_recurring_task',
      'reschedule_scheduled_job',
      'list_scheduled_jobs'
    ],
    terms: ['schedule', 'remind', 'later', 'tomorrow', 'recurring', 'xatirlat', 'sabah', 'saat']
  },
  {
    names: [
      'create_product_watch',
      'create_market_watch',
      'list_watches',
      'check_watch_now',
      'get_watch_history',
      'predict_watch'
    ],
    terms: ['watch', 'monitor', 'track', 'stock', 'price', 'crypto', 'share', 'izle', 'qiymet']
  },
  {
    names: ['open_admin_panel'],
    terms: [
      'admin panel',
      'panel',
      'dashboard',
      'settings page',
      'api key',
      'ayarlar',
      'idarə paneli'
    ]
  },
  {
    names: [
      'get_feed_updates',
      'add_feed_source',
      'import_x_following',
      'feed_setup_guide',
      'start_feed_setup',
      'list_feed_sources',
      'read_mail',
      'remove_feed_source'
    ],
    terms: [
      'feed',
      'gmail',
      'mailbox',
      'email',
      'mail',
      'məktub',
      'mektub',
      'inbox',
      'maillər',
      'mailler',
      'poçt',
      'linkedin',
      'facebook',
      'twitter',
      'tweet',
      'rss',
      'posted',
      'follow',
      'yenilik',
      'paylasim',
      'paylasib',
      'kim ne',
      'following',
      'izlediyim',
      'instagram',
      'gmail',
      'app password',
      'izlədiyim'
    ]
  },
  {
    names: [
      'ios_status',
      'ios_screen',
      'ios_screenshot',
      'ios_tap',
      'ios_swipe',
      'ios_type',
      'ios_press_button',
      'ios_open_app',
      'ios_lock'
    ],
    terms: ['iphone', 'my phone', 'telefonumda', 'telefonu', 'telefonda', 'ipad']
  },
  {
    names: ['get_token_usage'],
    terms: ['token', 'usage', 'cost', 'cache', 'inputtokens', 'outputtokens']
  },
  {
    names: ['read_bot_logs'],
    terms: [
      'log',
      'loglar',
      'error',
      'xəta',
      'xeta',
      'səbəb',
      'sebeb',
      'niyə işləmir',
      'nie islemir',
      'why',
      'broken',
      'diagnose',
      'problem'
    ]
  },
  {
    names: ['sleep_bot'],
    terms: [
      'sleep',
      'turn off',
      'shut down',
      'söndür',
      'sondur',
      'yat',
      'sus',
      'saatlıq',
      'saatliq'
    ]
  },
  {
    names: ['improve_own_code'],
    terms: [
      'self-fix',
      'improve yourself',
      'fix yourself',
      'your code',
      'own code',
      'öz kodunu',
      'oz kodunu',
      'özünü düzəlt',
      'ozunu duzelt',
      'develop',
      'irad'
    ]
  },
  {
    names: ['ask_choice'],
    terms: [
      'poll',
      'sorğu',
      'sorgu',
      'seçim',
      'secim',
      'icazə',
      'icaze',
      'buttons',
      'düymə',
      'duyme'
    ]
  },
  {
    names: ['restart_bot'],
    terms: ['restart', 'reboot', 'crash', 'yenidən başlat', 'yeniden baslat', 'restart et', 'özünü']
  },
  {
    names: ['execute_command'],
    terms: ['shell', 'terminal', 'command', 'run command', 'execute', 'komanda']
  },
  {
    names: ['ask_opinion', 'ask_codex', 'ask_gemini'],
    terms: ['opinion', 'second opinion', 'codex', 'gemini', 'another ai']
  },
  {
    names: ['list_playbooks', 'get_playbook', 'save_playbook', 'set_playbook_enabled'],
    terms: ['playbook', 'skill', 'workflow']
  }
];

module.exports = { INTENT_HINTS };
