// Shared section schemas, used from a _section.yaml with `schema: arksaw/<name>`. Each is the
// `page:` block of a _section.yaml, written as YAML so it reads the same as one.

export const PRESETS: Record<string, string> = {
  'arksaw/research-note': String.raw`
# A dated note that answers one question: the short answer at the top, the evidence in the
# middle, the recommendation at the end. Derived from Marionette's docs/research/ notes.
filename: '^[a-z0-9]+(-[a-z0-9]+)*\.md$'
fields:
  summary:
    type: string
    required: true
    description: One line for the section's contents list.
  nav_order:
    type: integer
  date:
    type: date
    description: The date of the last substantive revision.
headings:
  - text: Question
    hint: >-
      What we need to know and why, with links to the page that asks, and what the note covers.
      Then the short answer in one paragraph, and where the answer lands.
  - text: Setup
    optional: true
    hint: The hardware, firmware, settings and raw-log paths for anything measured.
  - text: Risks and unknowns
    optional: true
    hint: What could make the answer wrong, and what is not measured.
  - text: Recommendation
    hint: What to do, as bullets or numbered steps.
  - text: Sources
    optional: true
    hint: Code paths, documents and logs relied on.
additionalHeadings: true
new:
  file: '{slug}.md'
  frontMatter:
    date: '{date}'
`,
  'arksaw/flight-test': String.raw`
# One page per flight test: the plan before the test and the record after it. Derived from
# Marionette's docs/flight-tests/ pages and their template.
filename: '^ft-\d{3}-[a-z0-9]+(-[a-z0-9]+)*\.md$'
exclude: [template.md]
fields:
  summary:
    type: string
    required: true
    description: The objective in one line.
  nav_order:
    type: integer
    required: true
    description: The test's number, so the sidebar lists the tests in order.
  status:
    type: string
    enum: [planned, ready, flown, analysed, cancelled]
  date:
    type: date
    description: The day the test was flown.
headings:
  - text: Objective
    hint: What we want to do, in a sentence or two.
  - text: What we want to learn
    hint: The questions this test answers, or the hypotheses it checks.
  - text: Success criteria
    hint: Measurable, each with the number or condition that passes, and how it is measured.
  - text: Prerequisites
    hint: What must be built, flashed, decided or proven first.
  - text: Setup
    hint: The quad, the radio, the link, the video path, the room and the software, with versions.
  - text: Safety
    hint: How the project's safety rules apply to this test, and the abort criteria.
  - text: Procedure
    hint: Numbered steps, from power-up to packing up.
  - text: Data to record
    hint: Session IDs, telemetry logs, video, blackbox logs and notes.
  - text: Results
    hint: Empty until flown.
  - text: Analysis
    hint: Empty until flown.
  - text: Follow-ups
    hint: Empty until flown.
  - text: Open questions
    optional: true
    hint: Decisions this test needs that are not made yet.
additionalHeadings: false
new:
  file: 'ft-{n:3}-{slug}.md'
  title: 'FT-{n:3}: {title}'
  frontMatter:
    nav_order: '{n}'
    status: planned
`,
};

export const PRESET_NAMES = Object.keys(PRESETS).sort();
