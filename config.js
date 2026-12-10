// Non-secret settings only. This file is public on GitHub Pages.
// NEVER put API keys, SuperLeap tokens, Google credentials, or Apify/Anthropic/Gemini keys here.

export const CONFIG = Object.freeze({
  // Base URL of the n8n webhooks, no trailing slash. Paths like /console/leads are appended.
  N8N_BASE_URL: 'https://n8n.mesaschool.co.in/webhook',

  // 'production' | 'staging' | 'mock'
  ENVIRONMENT: 'production',

  // When true, writes and moves carry dryRun: true and n8n sends them to the "Test" sheet.
  DRY_RUN: false,

  // Accepted only by the in-browser mock backend. Has no effect against n8n.
  MOCK_PASSCODE: 'demo',

  // Only leads in this program are shown.
  PROGRAM_SCOPE: 'PGP',

  // Fields that must be filled before the tick (write) button works.
  // Lead Category is always required. To make only Category required, use: ['lead_category']
  REQUIRED_FIELDS: ['lead_category', 'year_of_ug_graduation', 'outcomes_category'],

  // Lead Category values offered in the dropdown (SuperLeap also allows Very High and Upper Medium).
  VISIBLE_CATEGORIES: ['High', 'Medium', 'Lower Medium', 'Low'],

  HIGH_CONFIDENCE: 0.85,        // threshold for "Select all high-confidence"
  POLL_INTERVAL_MS: 60000,      // auto-refresh while the AI is still working on any lead
  REQUEST_TIMEOUT_MS: 30000,    // treat n8n as timed out after this
  PAGE_SIZE: 24,                // cards per page

  SUPERLEAP_RECORD_URL: 'https://app.superleap.com/lead/records/{id}',

  // Used only when GET /console/meta does not return a list.
  // Values as found in SuperLeap on 10 Dec 2026.
  FALLBACK: {
    programs: ['PGP', 'UG', 'Forge', 'FFP', 'Hire with us', 'Arena', 'Ascend', 'Forge Instant Form',
      'PGP Instant Form', 'FFC', 'HR Program', 'Mesa Launchpad'],
    categories: ['High', 'Medium', 'Lower Medium', 'Low'],
    outcomes: ['H1', 'H2', 'H3', 'EIR', 'FS', 'Operator', 'M1'],
    ugYears: ['2028', '2027', '2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018',
      '2017', '2016', '2015', '2014', '2013', '2012', '2011', '2010', '2009', '2008', '2007', '2006',
      '2005', '2004', '2003', '2002', '2001', '2000', '2028 and beyond', 'On or before 2024', 'N/A'],
    matFunnels: ['TNB', 'TS', 'TSNC', 'TC'],
  },
});
