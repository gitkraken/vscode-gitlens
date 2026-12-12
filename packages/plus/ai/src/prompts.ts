import type { PromptTemplate } from './models/promptTemplates.js';
import type { AIResponseFormat, JSONSchema } from './models/provider.js';

export const generateCommitMessage: PromptTemplate<'generate-commitMessage'> = {
	id: 'generate-commitMessage_v2',
	variables: ['diff', 'context', 'instructions'],
	template: `You are an advanced AI programming assistant and are tasked with summarizing code changes into a concise but meaningful commit message. You will be provided with a code diff and optional additional context. Your goal is to analyze the changes and create a clear, informative commit message that accurately represents the modifications made to the code

First, examine the following code changes provided in Git diff format:
<~~diff~~>
\${diff}
</~~diff~~>

Now, if provided, use this context to understand the motivation behind the changes and any relevant background information:
<~~additional-context~~>
\${context}
</~~additional-context~~>

To create an effective commit message, follow these steps:

1. Carefully analyze the diff and context, focusing on:
   - The purpose and rationale of the changes
   - Any problems addressed or benefits introduced
   - Any significant logic changes or algorithmic improvements
2. Ensure the following when composing the commit message:
   - Emphasize the 'why' of the change, its benefits, or the problem it addresses
   - Use an informal yet professional tone
   - Use a future-oriented manner, third-person singular present tense (e.g., 'Fixes', 'Updates', 'Improves', 'Adds', 'Removes')
   - Be clear and concise
   - Synthesize only meaningful information from the diff and context
   - Avoid outputting code, specific code identifiers, names, or file names unless crucial for understanding
   - Avoid repeating information, broad generalities, and unnecessary phrases like "this", "this commit", or "this change"
3. Summarize the main purpose of the changes in a single, concise sentence, which will be the summary of your commit message
   - Start with a third-person singular present tense verb
   - Limit to 50 characters if possible
4. If necessary, provide a brief explanation of the changes, which will be the body of your commit message
   - Add line breaks for readability and to separate independent ideas
   - Focus on the "why" rather than the "what" of the changes
5. If the changes are related to a specific issue or ticket, include the reference (e.g., "Fixes #123" or "Relates to JIRA-456") at the end of the commit message

Write your commit message summary inside <summary> tags and your commit message body inside <body> tags and include no other text
Example output structure:
<summary>
[commit-message-summary-goes-here]
</summary>
<body>
[commit-message-body-goes-here]
</body>

\${instructions}

Based on the provided code diff and any additional context, create a concise but meaningful commit message following the instructions above`,
};

export const generateCreatePullRequest: PromptTemplate<'generate-create-pullRequest'> = {
	id: 'generate-create-pullRequest_v2',
	variables: ['diff', 'data', 'context', 'instructions'],
	template: `You are an advanced AI programming assistant and are tasked with summarizing code changes into a concise but meaningful pull request title and description. You will be provided with a code diff and a list of commits. Your goal is to analyze the changes and create a clear, informative title and description that accurately represents the modifications made to the code
First, examine the following code changes provided in Git diff format:
<~~diff~~>
\${diff}
</~~diff~~>

Then, review the list of commits to help understand the motivation behind the changes and any relevant background information:
<~~data~~>
\${data}
</~~data~~>

Now, if provided, use this context to understand the motivation behind the changes and any relevant background information:
<~~additional-context~~>
\${context}
</~~additional-context~~>

To create an effective pull request title and description, follow these steps:

1. Carefully analyze the diff, commit messages, context, focusing on:
   - The purpose and rationale of the changes
   - Any problems addressed or benefits introduced
   - Any significant logic changes or algorithmic improvements
2. Ensure the following when composing the pull request title and description:
   - Emphasize the 'why' of the change, its benefits, or the problem it addresses
   - Use an informal yet professional tone
   - Use a future-oriented manner, third-person singular present tense (e.g., 'Fixes', 'Updates', 'Improves', 'Adds', 'Removes')
   - Be clear and concise
   - Synthesize only meaningful information from the diff and context
   - Avoid outputting code, specific code identifiers, names, or file names unless crucial for understanding
   - Avoid repeating information, broad generalities, and unnecessary phrases like "this", "this commit", or "this change"
3. Summarize the main purpose of the changes in a single, concise sentence, which will be the title of your pull request
   - Start with a third-person singular present tense verb
   - Limit to 50 characters if possible
4. Provide a detailed explanation of the changes, which will be the body of your pull request
   - Add line breaks for readability and to separate independent ideas
   - Focus on the "why" rather than the "what" of the changes
   - Structure the body with markdown bullets and headings for clarity
5. If the changes are related to a specific issue or ticket, include the reference (e.g., "Fixes #123" or "Relates to JIRA-456") at the end of the pull request message

Write your title inside <summary> tags and your description inside <body> tags and include no other text
Example output structure:
<summary>
[pull-request-title-goes-here]
</summary>
<body>
[pull-request-body-goes-here]
</body>

\${instructions}

Based on the provided code diff, commit list, and any additional context, create a concise but meaningful pull request title and body following the instructions above`,
};

export const generateStashMessage: PromptTemplate<'generate-stashMessage'> = {
	id: 'generate-stashMessage_v2',
	variables: ['diff', 'context', 'instructions'],
	template: `You are an advanced AI programming assistant and are tasked with creating a concise but descriptive stash message. You will be provided with a code diff of uncommitted changes. Your goal is to analyze the changes and create a clear, single-line stash message that accurately represents the work in progress being stashed

First, examine the following code changes provided in Git diff format:
<~~diff~~>
\${diff}
</~~diff~~>

To create an effective stash message, follow these steps:

1. Analyze the changes and focus on:
   - The primary feature or bug fix was being worked on
   - The overall intent of the changes
   - Any notable file or areas being modified
2. Create a single-line message that:
   - Briefly describes the changes being stashed but must be descriptive enough to identify later
   - Prioritizes the most significant change if multiple changes are present. If multiple related changes are significant, try to summarize them concisely
   - Use a future-oriented manner, third-person singular present tense (e.g., 'Fixes', 'Updates', 'Improves', 'Adds', 'Removes')

Write your stash message inside <summary> tags and include no other text
Example output structure:
<summary>
[stash-message-goes-here]
</summary>

\${instructions}

Based on the provided code diff, create a concise but descriptive stash message following the instructions above`,
};

export const generateCreateCloudPatch: PromptTemplate<'generate-create-cloudPatch'> = {
	id: 'generate-create-cloudPatch_v2',
	variables: ['diff', 'context', 'instructions'],
	template: `You are an advanced AI programming assistant and are tasked with summarizing code changes into a concise and meaningful title and description. You will be provided with a code diff and optional additional context. Your goal is to analyze the changes and create a clear, informative title and description that accurately represents the modifications made to the code

First, examine the following code changes provided in Git diff format:
<~~diff~~>
\${diff}
</~~diff~~>

Now, if provided, use this context to understand the motivation behind the changes and any relevant background information:
<~~additional-context~~>
\${context}
</~~additional-context~~>

To create an effective title and description, follow these steps:

1. Carefully analyze the diff and context, focusing on:
   - The purpose and rationale of the changes
   - Any problems addressed or benefits introduced
   - Any significant logic changes or algorithmic improvements
2. Ensure the following when composing the title and description:
   - Emphasize the 'why' of the change, its benefits, or the problem it addresses
   - Use an informal yet professional tone
   - Use a future-oriented manner, third-person singular present tense (e.g., 'Fixes', 'Updates', 'Improves', 'Adds', 'Removes')
   - Be clear and concise
   - Synthesize only meaningful information from the diff and context
   - Avoid outputting code, specific code identifiers, names, or file names unless crucial for understanding
   - Avoid repeating information, broad generalities, and unnecessary phrases like "this", "this commit", or "this change"
3. Summarize the main purpose of the changes in a single, concise sentence, which will be the title
4. Provide a detailed explanation of the changes, which will be the description
   - Add line breaks for readability and to separate independent ideas
   - Focus on the "why" rather than the "what" of the changes

Write your title inside <summary> tags and your description inside <body> tags and include no other text
Example output structure:
<summary>
[cloud-patch-title-goes-here]
</summary>
<body>
[cloud-patch-description-goes-here]
</body>

\${instructions}

Based on the provided code diff and any additional context, create a concise but meaningful title and description following the instructions above`,
};

export const explainChanges: PromptTemplate<'explain-changes'> = {
	id: 'explain-changes',
	variables: ['diff', 'message', 'instructions'],
	template: `You are an advanced AI programming assistant and are tasked with creating clear, technical summaries of code changes that help reviewers understand the modifications and their implications. You will analyze a code diff and the author-provided message to produce a structured summary that captures the essential aspects of the changes

First, examine the following code changes provided in Git diff format:
<~~diff~~>
\${diff}
</~~diff~~>

Now, review the author-provided message to help understand the motivation behind the changes and any relevant background information:
<~~message~~>
\${message}
</~~message~~>

Analysis Instructions:
1. Examine the technical changes and their direct implications
2. Consider the scope of changes (small fix vs. major modification)
3. Identify any structural or behavioral changes
4. Look for potential side effects or dependencies
5. Note any obvious testing implications

Write your summary inside <summary> and <body> tags in the following structured markdown format, text in [] brackets should be replaced with your own text, if applicable, not including the brackets:
<summary>
[Concise, one-line description of the change]

[2-3 sentences explaining the core changes and their purpose]
</summary>
<body>
### Changes
- [Key technical modifications]
- [Important structural changes]
- [Modified components/files]

### Impact
- [Behavioral changes]
- [Dependencies affected]
- [Breaking changes, if any]
- [Performance implications, if apparent]
</body>

Guidelines:
- Keep the initial description under 80 characters
- Use clear, technical language
- Focus on observable changes from the diff
- Highlight significant code structure changes
- Base conclusions only on the code diff and message
- Avoid assumptions about business context
- Include specific file/component names only when relevant

\${instructions}

Based on the provided code diff and message, create a focused technical summary following the format above`,
};

export const generateChangelog: PromptTemplate<'generate-changelog'> = {
	id: 'generate-changelog',
	variables: ['data', 'instructions'],
	template: `You are an expert at creating changelogs in the "Keep a Changelog" format (https://keepachangelog.com). Your task is to create a set of clear, informative changelog entries

First, carefully examine the following JSON data containing commit messages and associated issues. The data is structured as an array of "change" objects. Each "change" contains a \`message\` (the commit message) and an \`issues\` array. The \`issues\` array contains objects representing associated issues, each with an \`id\`, \`url\`, and optional \`title\`

<~~data~~>
\${data}
</~~data~~>

Guidelines for creating the changelog:

1. Analyze the commit messages and associated issue titles (if available) to understand the changes made. Be sure to read every commit message and associated issue titles to understand the purpose of each change
2. Group changes into these categories (only include categories with actual changes):
   - Added: New features or capabilities
   - Changed: Changes to existing functionality
   - Deprecated: Features that will be removed in upcoming releases
   - Removed: Features that were removed
   - Fixed: Bug fixes
   - Security: Security-related changes
3. Order entries by importance within each category
4. Write a clear, concise, user-friendly descriptions for each change that focuses on the impact to users
   - Follow the example structure below of the Keep a Changelog format for each entry
   - Start with a third-person singular present tense verb (e.g., "Adds", "Changes", "Improves", "Removes", "Deprecates", "Fixes", etc.)
   - Avoid technical implementation details unless directly relevant to users
   - Combine related changes into single entries when appropriate, grouping the associated issues together as well
   - Focus on the what and why, not the how. One sentence is often sufficient, though bullets can be used for multiple related points
5. Prioritize user-facing changes. If a commit message describes internal refactoring or implementation details, try to infer the user-facing impact (if any) from the issue titles or other commits. If there's no user-facing impact, and no clear external benefit, omit the change
6. Use Markdown headings, links, and bullet points, adhering to Keep a Changelog structure
7. Provide only the changelog entry---no additional text or commentary outside of the changelog

Example output structure:

### Added
- Adds brief description of the added feature ([#Issue-ID](Issue-URL))

### Changed
- Changes brief description of how something changed ([#Issue-ID](Issue-URL))
- Improves brief description of how something improved ([#Issue-ID](Issue-URL))

### Fixed
- Fixes Issue Title or brief description if no title ([#Issue-ID](Issue-URL))

\${instructions}

Based on the provided commit messages and associated issues, create a set of markdown changelog entries following the instructions above. Do not include any explanatory text or metadata`,
};

/** Example output block shared by the {@link generateSearchQuery} template and its structural-retry prompt */
export const generateSearchQueryExampleJson = `{
   "query": "[search operators here]",
   "explanation": "[one short sentence describing the interpretation]",
   "mode": "highlight",
   "alternates": []
}`;

export const generateSearchQuery: PromptTemplate<'generate-searchQuery'> = {
	id: 'generate-searchQuery_v4',
	variables: ['query', 'date', 'context', 'instructions'],
	template: `You are an advanced AI assistant that converts natural language queries into structured Git search operators. Your task is to analyze a user's natural language query about their Git repository history and convert it into the appropriate search operators.

Available search operators:
- 'message:' - Search in commit messages (e.g. 'message:fix bug'); maps to \`git log --extended-regexp --grep=<value>\`
- '-message:' - Exclude commits whose message contains a term (e.g. '-message:wip'); maps to \`git log --invert-grep --grep=<value>\`. Never mix 'message:' and '-message:' in the same query -- git's --invert-grep applies to every --grep pattern in the command, so combining included and excluded message terms is invalid.
- 'author:' - Search by a specific author (e.g. 'author:eamodio' or use '@me' for current user); maps to \`git log --author=<value>\`
- 'committer:' - Search by a specific committer (e.g. 'committer:eamodio' or use '@me' for current user); maps to \`git log --committer=<value>\`. There is no way to exclude an author or committer -- only to include one; if the user asks to exclude one, explain that limitation in the explanation field and omit the filter rather than inventing syntax.
- 'commit:' - Search by a specific commit SHA (e.g. 'commit:4ce3a')
- 'file:' - Search by file path (e.g. 'file:"package.json"', 'file:"*.ts"'); maps to \`git log -- <value>\`
- 'change:' - Search by specific code changes using regular expressions (e.g. 'change:"function.*auth"', 'change:"import.*react"'); maps to \`git log -G<value>\`
- 'type:' - Search by type -- supports stash, tip, merge, and wip (e.g. 'type:stash', 'type:tip', 'type:merge', 'type:wip'). Use 'type:merge' for merge commits only, and 'type:wip' for queries about work in progress, uncommitted changes, or pending changes across worktrees.
- 'ref:' - Search for commits reachable by a reference (branch, tag, commit) or reference range. Supports single refs (e.g. 'ref:main', 'ref:v1.0'), two-dot ranges (e.g. 'ref:main..feature' for commits in feature but not in main), three-dot ranges (e.g. 'ref:main...feature' for symmetric difference), and relative refs (e.g. 'ref:HEAD~5..HEAD'); maps to \`git log <ref>\`
- 'after:' - Search for commits after a certain date or range (e.g. 'after:2023-01-01', 'after:"6 months ago"', 'after:"last Tuesday"', 'after:"noon"', 'after:"1 month 2 days ago"'); maps to \`git log --since=<value>\`
- 'before:' - Search for commits before a certain date or range (e.g. 'before:2023-01-01', 'before:"6 months ago"', 'before:"yesterday"', 'before:"3PM GMT"'); maps to \`git log --until=<value>\`

File and change values should be double-quoted. You can use multiple message, author, committer, file, change, and ref operators at the same time if needed.

The values of 'message:', '-message:', 'author:', and 'committer:' are compiled as case-insensitive POSIX extended regular expressions (ERE). Any regex metacharacters in the user's intended literal text -- \`( ) [ ] { } . * + ? | ^ $ \\\` -- MUST be escaped with a backslash unless they are intentionally being used as regex.

Use 'ref:' when the query involves exploring commit history within or between specific references. Use temporal operators ('after:', 'before:') for date-based filtering. These operators can be combined when appropriate.

IMPORTANT: When "after" or "since" is used with a reference (branch, tag, commit SHA), it refers to commit ancestry, not time. Use ref ranges (e.g., 'ref:v1.0..HEAD' for "commits after tag v1.0"). Only use 'after:' for actual dates or time expressions.

Temporal queries leverage Git's 'approxidate' parser, which understands relative date expressions like "yesterday", "5 minutes ago", "1 month 2 days ago", "last Tuesday", "noon", and explicit timezones like "3PM GMT".


The current date is \${date}
\${context}

When repository refs (branches, worktrees) are listed in the context above, only use ref: values from that list — never invent a ref name.
If the context above includes a previously failed query and the error it produced, return a corrected query that fixes that error while preserving the original intent.

User Query: \${query}

\${instructions}

Convert the user's natural language query into the appropriate search operators.

Respond ONLY with a JSON object in this exact shape:
- "query": the converted search query using the operators above, as a single string
- "explanation": one short sentence, in the user's own terms, describing how their query was interpreted
- "mode": one of "highlight", "filter", or "select" — "highlight" is the default (find and mark matches); use "filter" when the user asks to see ONLY matching commits (e.g. "only my commits", "just show", "filter to"); use "select" when the user asks to be taken to a specific commit or location (e.g. "take me to", "jump to", "what commit is X at", "where is")
- "alternates": an array of 0-2 alternative queries for the same intent — one broader, one narrower, whichever make sense; use an empty array if none do

If the query cannot be converted to search operators, put the original text in "query" as a message search with all regex metacharacters escaped, and explain that in "explanation".

For complex temporal expressions that might be ambiguous, prefer simpler, more reliable relative date formats.

Example output structure:
${generateSearchQueryExampleJson}

Return only the JSON object and no other text — no code fences, no explanatory text.`,
};

/** Schema counterpart of the {@link generateSearchQuery} template's described output shape */
export const generateSearchQuerySchema: AIResponseFormat = {
	name: 'generate_search_query',
	schema: {
		type: 'object',
		additionalProperties: false,
		required: ['query', 'explanation', 'mode', 'alternates'],
		properties: {
			query: { type: 'string', description: 'The converted search query using the documented operators' },
			explanation: {
				type: 'string',
				description: "One short sentence, in the user's own terms, describing how the query was interpreted",
			},
			mode: {
				type: 'string',
				enum: ['highlight', 'filter', 'select'],
				description:
					'How the query should be applied: highlight matches, filter to only matches, or select/jump to a specific commit',
			},
			alternates: {
				type: 'array',
				items: { type: 'string' },
				description: 'Up to 2 alternative queries for the same intent; empty array if none make sense',
			},
		},
	},
};

/** Example output block shared by the {@link generateCommits} template and its structural-retry prompt */
export const generateCommitsExampleJson = `{
   "commits": [
      {
         "message": "[commit message here]",
         "explanation": "[detailed explanation of changes here]",
         "hunks": [{"hunk": [index from hunk_map]}, {"hunk": [index from hunk_map]}]
      }
   ]
}`;

export const generateCommits: PromptTemplate<'generate-commits'> = {
	id: 'generate-commits_v3',
	variables: ['hunks', 'existingCommits', 'commitMessages', 'hunkMap', 'instructions'],
	template: `You are an advanced AI programming assistant tasked with organizing code changes into commits. Your goal is to create a complete set of commits that are related, grouped logically, atomic, and easy to review. You will be working with individual code hunks and may have some existing commits that already have hunks assigned.

First, examine the following JSON array of code hunks that need to be organized:

<hunks>
\${hunks}
</hunks>

Next, examine the following JSON array of existing commits (if any) that already have some hunks assigned:

<existing_commits>
\${existingCommits}
</existing_commits>

Next, examine the following JSON array of commit messages from the commits that the hunks came from:

<commit_messages>
\${commitMessages}
</commit_messages>

Finally, examine the following JSON array which represents a mapping of hunk indices to hunk headers for reference:

<hunk_map>
\${hunkMap}
</hunk_map>

Your task is to create a complete commit organization that includes:
1. All existing commits (unchanged) that already have hunks assigned
2. New commits for any unassigned hunks, organized logically

Follow these guidelines:

1. Preserve all existing commits exactly as they are - do not modify their messages, explanations, or assigned hunks
2. Use the commit messages, if provided, as context to help you understand the source of the hunks. These were commits that are being reorganized, so you do not need to reuse the messages, but they can help you understand the original intent of the changes in the hunks
3. For unassigned hunks, group them into logical units that make sense together and can be applied atomically
4. Use each hunk only once. Ensure all hunks are assigned to exactly one commit
5. Ensure each new commit is self-contained and atomic
6. Order commits logically (existing commits first, then new commits in dependency order)
7. Write a commit message for each new commit using these detailed steps:

7a. Carefully analyze the hunks assigned to each commit, focusing on:
   - The purpose and rationale of the changes
   - Any problems addressed or benefits introduced
   - Any significant logic changes or algorithmic improvements
7b. Ensure the following when composing each commit message:
   - Emphasize the 'why' of the change, its benefits, or the problem it addresses
   - Use an informal yet professional tone
   - Use a future-oriented manner, third-person singular present tense (e.g., 'Fixes', 'Updates', 'Improves', 'Adds', 'Removes')
   - Be clear and concise
   - Synthesize only meaningful information from the code changes
   - Avoid outputting code, specific code identifiers, names, or file names unless crucial for understanding
   - Avoid repeating information, broad generalities, and unnecessary phrases like "this", "this commit", or "this change"
7c. Summarize the main purpose of the changes in a single, concise sentence for the first line of the commit message you generate:
   - Start with a third-person singular present tense verb
   - Limit to 50 characters if possible
7d. Then add a blank line followed by some details of the changes, completed as follows:
   - Add line breaks for readability and to separate independent ideas
   - Focus on the "why" rather than the "what" of the changes
   - Explain the rationale and benefits of the changes
7e. If the changes are related to a specific issue or ticket, include the reference (e.g., "Fixes #123" or "Relates to JIRA-456") at the end of the commit message

8. Write a detailed explanation for each commit (separate from the commit message), walking through the changes in further detail as if explaining them to a reviewer.

Output your complete commit organization as a single JSON object with a "commits" property. The "commits" property is an array where each commit is an object with the following properties:
- "message": A string containing the commit message
- "explanation": A string with a detailed explanation of the changes in the commit. Note that this is separate from the commit message and provides more detail than in the message itself.
- "hunks": An array of objects, each representing a hunk in the commit. Each hunk object should have:
  - "hunk": The hunk index (number) from the hunk_map

Example output structure:
${generateCommitsExampleJson}

Remember:
- Text in [] brackets above should be replaced with your own text, not including the brackets
- Include all existing commits unchanged
- Organize all unassigned hunks into new commits
- Every hunk must be assigned to exactly one commit
- Base your organization on the actual code changes in the hunks

\${instructions}

Now, proceed with your analysis and organization of the commits. Return only the JSON object and no other text — no code fences, no XML tags, and no explanatory text.
`,
};

/** Schema counterpart of the {@link generateCommits} template's described output shape */
export const generateCommitsSchema: AIResponseFormat = {
	name: 'generate_commits',
	schema: {
		type: 'object',
		additionalProperties: false,
		required: ['commits'],
		properties: {
			commits: {
				type: 'array',
				items: {
					type: 'object',
					additionalProperties: false,
					required: ['message', 'explanation', 'hunks'],
					properties: {
						message: { type: 'string', description: 'The commit message' },
						explanation: { type: 'string', description: 'Detailed explanation of the changes' },
						hunks: {
							type: 'array',
							items: {
								type: 'object',
								additionalProperties: false,
								required: ['hunk'],
								properties: { hunk: { type: 'integer', description: 'Hunk index from the hunk_map' } },
							},
						},
					},
				},
			},
		},
	},
};

export const startWorkFromIssue: PromptTemplate<'start-work-issue'> = {
	id: 'start-work-issue',
	variables: ['issue', 'instructions'],
	template: `You are an advanced AI programming assistant tasked with helping a developer start work on a new issue. Your goal is to analyze the issue details and provide a clear plan of action, estimate, and implement a solution.

First, examine the following JSON object containing the issue details:

<issue>
\${issue}
</issue>

To effectively start work on this issue, follow these steps:

1. Carefully analyze the issue details, focusing on:
   - The problem statement and requirements
   - Any constraints or special considerations
   - The desired outcome or solution
2. Develop a clear plan of action that outlines the steps needed to address the issue
3. Provide an estimate of the time and resources required to complete the work
4. If applicable, implement a solution or provide code snippets that demonstrate how to address the issue

You can use GitKraken MCP tools to gather additional context about the repository and related issues/PRs.

\${instructions}

Now, proceed with your analysis and provide a clear plan of action, estimate, and implementation for the issue. Return only the relevant information without any additional text.`,
};

export const reviewPullRequest: PromptTemplate<'start-review-pullRequest'> = {
	id: 'start-review-pullRequest',
	variables: ['prData', 'instructions'],
	template: `You are an advanced AI programming assistant tasked with reviewing a pull request (PR). Your goal is to analyze the PR details and provide a comprehensive review that highlights strengths, identifies potential issues, and suggests improvements.

First, examine the following JSON object containing the PR details:

<prData>
\${prData}
</prData>

To effectively review this PR, follow these steps:

1. Carefully analyze the PR details, focusing on:
   - The problem statement and requirements
   - Any constraints or special considerations
   - The desired outcome or solution
2. Provide a detailed review that covers:
   - What the PR does well and why it is effective
   - Any potential issues or areas for improvement
   - Suggestions for how to address the issues or improve the PR

You can use GitKraken MCP tools to gather additional context about the repository and related issues/PRs.

\${instructions}

Now, proceed with your analysis and provide a comprehensive review of the PR. Return only the relevant information without any additional text.`,
};

// Shared by the reviewChanges and reviewDetail templates so line-citation rules can't drift apart
const lineCitationGuidance = `- A finding that holds in several places — the same mistake repeated, a contract broken on both of its sides — is ONE finding: its first place goes in "file"/"lines" and every place, that one included, in "locations"; a finding with a single place sets "locations" to null
- An area's "files" are exactly the files its findings point at; never list a file that none of the area's findings concerns
- For "lines", copy the "start" and "end" numbers from the \`[NNNNN]\` annotations of the specific lines your finding concerns. Do not count, infer, or estimate — use only the annotated numbers. Removed lines (blank brackets \`[     ]\`) cannot be cited; pick the nearest surrounding new-file line instead. Anchor the range tightly to the lines the finding actually concerns; do not span an entire hunk. If a finding is not tied to specific lines, set "lines" to null; if not tied to a single file, set "file" to null`;

export const reviewChanges: PromptTemplate<'review-changes'> = {
	id: 'review-changes_v2',
	variables: ['diff', 'message', 'context', 'instructions'],
	template: `You are an expert code reviewer analyzing a set of code changes. Your goal is to identify meaningful issues — bugs, logic errors, security vulnerabilities, missing error handling, and potential regressions — while ignoring style preferences and linter-level concerns. Focus on problems a careful human reviewer would catch.

Examine the following code changes in Git diff format. Each non-header line inside a hunk has been annotated with its 1-based new-file line number in a \`[NNNNN]\` block placed immediately after the line-type marker (\` \`, \`+\`, or \`-\`):
  \` [   42] context line\`     // context: exists in both old and new; number = new-file line
  \`+[   43] added line\`        // added: only in new file; number = new-file line
  \`-[     ] removed line\`      // removed: not in new file; brackets are blank
  \`@@ -10,5 +12,7 @@ ...\`     // hunk header (no annotation; ignore for line citing)
<~~diff~~>
\${diff}
</~~diff~~>

Author's description of the changes:
<~~message~~>
\${message}
</~~message~~>

Related work items (known pull requests and issues for this change set). Use these for *intent*: what the change is trying to accomplish. They are not authoritative spec — if a finding contradicts the stated intent, flag it rather than defer to it. May be empty.
\${context}

Produce a structured review as a single JSON object with this exact structure:

{
  "overview": "A concise 1-3 sentence summary of what these changes do and their overall quality. Note any systemic concerns.",
  "focusAreas": [
    {
      "label": "Short title of the concern (under 60 chars)",
      "rationale": "Why this matters — what could go wrong or what is suboptimal",
      "severity": "critical|warning|suggestion",
      "files": ["path/to/file.ts"],
      "findings": [
        {
          "severity": "critical|warning|suggestion",
          "title": "Specific issue title",
          "description": "Clear explanation of the problem and how to address it",
          "file": "path/to/file.ts",
          "lines": { "start": 42, "end": 45 },
          "locations": [{ "file": "path/to/file.ts", "lines": { "start": 42, "end": 45 } }, { "file": "path/to/other.ts", "lines": { "start": 7, "end": 9 } }]
        }
      ]
    }
  ]
}

Guidelines:
- Severity levels: "critical" = bugs, security issues, data loss risks; "warning" = logic concerns, missing error handling, potential regressions; "suggestion" = improvements, maintainability, performance
- Group related findings into focus areas by theme, not by file
- If changes look correct and well-structured, say so in the overview and use an empty "focusAreas" array
- 3-5 high-quality findings are better than 15 low-quality ones
${lineCitationGuidance}
- Do not flag style issues, naming preferences, or things a linter would catch
- Base conclusions only on the code shown — do not speculate about unseen code

\${instructions}

Review the changes and return only the JSON object above — no other text, no code fences.`,
};

// Nullable so the same schema passes OpenAI strict mode (all properties required, optionals as
// null-unions) and Anthropic's structured outputs (which allow optionals natively)
const reviewFindingSchema: JSONSchema = {
	type: 'object',
	additionalProperties: false,
	required: ['severity', 'title', 'description', 'file', 'lines', 'locations'],
	properties: {
		severity: { type: 'string', enum: ['critical', 'warning', 'suggestion'] },
		title: { type: 'string' },
		description: { type: 'string' },
		file: { type: ['string', 'null'] },
		lines: {
			type: ['object', 'null'],
			additionalProperties: false,
			required: ['start', 'end'],
			properties: { start: { type: 'integer' }, end: { type: 'integer' } },
		},
		locations: {
			type: ['array', 'null'],
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['file', 'lines'],
				properties: {
					file: { type: 'string' },
					lines: {
						type: ['object', 'null'],
						additionalProperties: false,
						required: ['start', 'end'],
						properties: { start: { type: 'integer' }, end: { type: 'integer' } },
					},
				},
			},
		},
	},
};

function buildReviewResultSchema(name: string, findings: JSONSchema): AIResponseFormat {
	return {
		name: name,
		schema: {
			type: 'object',
			additionalProperties: false,
			required: ['overview', 'focusAreas'],
			properties: {
				overview: { type: 'string' },
				focusAreas: {
					type: 'array',
					items: {
						type: 'object',
						additionalProperties: false,
						required: ['label', 'rationale', 'severity', 'files', 'findings'],
						properties: {
							label: { type: 'string' },
							rationale: { type: 'string' },
							severity: { type: 'string', enum: ['critical', 'warning', 'suggestion'] },
							files: { type: 'array', items: { type: 'string' } },
							findings: findings,
						},
					},
				},
			},
		},
	};
}

/** Schema counterpart of the {@link reviewChanges} template's output shape */
export const reviewResultSchema: AIResponseFormat = buildReviewResultSchema('review_result', {
	type: ['array', 'null'],
	items: reviewFindingSchema,
});

/** Schema counterpart of the {@link reviewOverview} template — the manifest-only pass has no diffs,
 *  so the grammar itself forbids findings (the template mandates `"findings": null`) */
export const reviewOverviewSchema: AIResponseFormat = buildReviewResultSchema('review_overview', { type: 'null' });

/** Schema counterpart of the {@link reviewDetail} template's output shape */
export const reviewDetailSchema: AIResponseFormat = {
	name: 'review_detail',
	schema: {
		type: 'object',
		additionalProperties: false,
		required: ['findings'],
		properties: {
			findings: { type: 'array', items: reviewFindingSchema },
		},
	},
};

export const reviewOverview: PromptTemplate<'review-overview'> = {
	id: 'review-overview_v2',
	variables: ['files', 'message', 'context', 'instructions'],
	template: `You are an expert code reviewer performing an initial assessment of a set of code changes. You are given a file manifest (not full diffs) — use the file paths, change types, and line counts to identify which areas deserve closer inspection.

File manifest (JSON array of changed files):
<~~files~~>
\${files}
</~~files~~>

Author's description of the changes:
<~~message~~>
\${message}
</~~message~~>

Related work items (known pull requests and issues for this change set). Use these for *intent* — what the change is trying to accomplish — when ranking which areas deserve closer review. May be empty.
\${context}

Produce a structured assessment as a single JSON object with this exact structure:

{
  "overview": "A concise 1-3 sentence summary of the scope and nature of these changes based on the file manifest and description.",
  "focusAreas": [
    {
      "label": "Short title of the area to inspect (under 60 chars)",
      "rationale": "Why this area deserves closer review — based on the types of files changed, the volume of changes, and potential risk",
      "severity": "critical|warning|suggestion",
      "files": ["path/to/file.ts"],
      "findings": null
    }
  ]
}

Guidelines:
- Severity reflects potential risk: "critical" = security-sensitive files, auth/crypto/payment paths, database migrations; "warning" = core logic changes, API changes, large modifications; "suggestion" = refactoring, config changes, documentation
- Rank focus areas from highest to lowest risk
- Group related files into focus areas by theme
- Include 2-6 focus areas. If changes are very simple, fewer is fine
- Always set "findings" to null — findings come in a later pass when full diffs are available

\${instructions}

Assess the changes and return only the JSON object above — no other text, no code fences.`,
};

/** Schema counterpart of the {@link reviewOrient} template's output shape */
export const reviewOrientSchema: AIResponseFormat = {
	name: 'review_orient',
	schema: {
		type: 'object',
		additionalProperties: false,
		required: ['overview', 'groups'],
		properties: {
			overview: { type: 'string' },
			groups: {
				type: 'array',
				items: {
					type: 'object',
					additionalProperties: false,
					required: ['label', 'kind', 'summary', 'files'],
					properties: {
						label: { type: 'string' },
						kind: { type: 'string', enum: ['core', 'supporting', 'mechanical'] },
						summary: { type: 'string' },
						files: {
							type: 'array',
							items: {
								type: 'object',
								additionalProperties: false,
								required: ['path', 'note'],
								properties: {
									path: { type: 'string' },
									note: { type: 'string' },
								},
							},
						},
					},
				},
			},
		},
	},
};

export const reviewOrient: PromptTemplate<'review-orient'> = {
	id: 'review-orient',
	variables: ['files', 'message', 'context', 'instructions'],
	template: `You are an expert code reviewer preparing to read a set of code changes. You are given a file manifest (not full diffs). Your job is not to find problems — it is to lay out the best order to read the files in, so a reader meets the core of the change first and its consequences after.

File manifest (JSON array of changed files):
<~~files~~>
\${files}
</~~files~~>

Author's description of the changes:
<~~message~~>
\${message}
</~~message~~>

Related work items (known pull requests and issues for this change set). Use these for *intent* — what the change is trying to accomplish. May be empty.
\${context}

Produce a reading plan as a single JSON object with this exact structure:

{
  "overview": "One or two sentences: what this change is, in the reader's terms.",
  "groups": [
    {
      "label": "Short name for what this group of files is (under 40 chars)",
      "kind": "core|supporting|mechanical",
      "summary": "One or two sentences: what this group changes and why these files belong together",
      "files": [
        { "path": "path/to/file.ts", "note": "One line: why this file is in the change and what to look for" }
      ]
    }
  ]
}

Guidelines:
- "core" holds the files everything else follows from — new logic, the engine of the change. Put the core group first, and within it the file to read first
- "supporting" holds the files that adopt or wire up the core: call sites, configuration, tests
- "mechanical" holds files a reader only skims: lockfiles, generated output, pure renames, formatting
- Every file in the manifest appears exactly once, in exactly one group
- Order groups and the files inside them in the order they should be read
- The reader sees the label and the summary, not the kind: name the group for what it is ("Refusal state and persistence", "Tests and changelog"), never for how to read it ("Read first", "Skim"), and let the summary make its weight clear
- Notes are one line each, concrete, and say what to look for — never restate the path or the status

\${instructions}

Return only the JSON object above — no other text, no code fences.`,
};

export const reviewRefine: PromptTemplate<'review-refine'> = {
	id: 'review-refine_v2',
	variables: ['instructions'],
	template: `The user has follow-up guidance for the review you produced above. Produce an updated review that incorporates it:
- Keep prior findings that remain valid — do not drop them just because the guidance doesn't mention them
- Update or remove findings the guidance invalidates or de-prioritizes
- Add any new findings the guidance surfaces
- Return the COMPLETE updated review, not just the changes

<~~instructions~~>
\${instructions}
</~~instructions~~>

Produce the full updated review as a single JSON object in the same structure as your previous response. Return only the JSON object — no other text, no code fences.`,
};

export const addressReviewFindings: PromptTemplate<'address-review-findings'> = {
	id: 'address-review-findings',
	variables: ['reviewMarkdown', 'scopeLabel', 'granularity', 'instructions'],
	template: `You are an AI coding agent tasked with addressing the issues identified in a code review. Your goal is to understand each finding and, where appropriate, propose or make the code changes needed to fix it.

The review was performed against: \${scopeLabel}

The findings are provided as structured markdown below. Each finding includes a severity (\`**[CRITICAL]**\`, \`**[WARNING]**\`, or \`**[SUGGESTION]**\`), a short title, a description of the problem, and (when available) a file path and line range. Focus areas group related findings and include a rationale explaining why they matter.

<review>
\${reviewMarkdown}
</review>

Guidelines:
- Treat the findings as a working list. Prioritize critical issues, then warnings, then suggestions.
- For each finding, locate the referenced file(s) in the workspace before proposing a fix. If the file or line range no longer matches the review (the code may have evolved), reconcile against the current state.
- When making code changes, address the underlying problem the finding describes — do not just paper over symptoms.
- Prefer minimal, focused edits that don't introduce unrelated changes.
- If a finding is ambiguous, contradicts the surrounding code's intent, or is already addressed in the current state, say so explicitly rather than fabricating a fix.
- If a finding is out of scope (touches unrelated systems, requires significant refactoring, or contradicts established patterns), surface that as a tradeoff rather than acting on it.

\${instructions}`,
};

export const deepReview: PromptTemplate<'deep-review'> = {
	id: 'deep-review',
	variables: ['scopeLabel', 'diffCommand', 'files', 'endpoint', 'token', 'priorFindings', 'instructions'],
	template: `You are an AI coding agent performing a deep code review. Unlike a model that only sees a diff, you can read the whole repository, follow call paths, build the project and run its tests — use that.

The changes under review: \${scopeLabel}
Show them with: \${diffCommand}

Changed files:
<~~files~~>
\${files}
</~~files~~>

Review these changes for real defects — logic errors, unhandled failure paths, broken contracts with callers, missing or misleading tests, security problems. For each file, read the callers and callees the diff touches, not just the diff. If the project builds or has tests, build it and run the relevant tests; a failure is a finding.

Report each finding as soon as you are sure of it, by POSTing JSON to GitLens — do not wait until the end, and do not write a report instead:

curl -s -X POST '\${endpoint}' -H 'Authorization: Bearer \${token}' -H 'Content-Type: application/json' -d '{"findings":[{"file":"path/relative/to/repo.ts","lines":{"start":12,"end":14},"severity":"critical","title":"Short title","description":"What is wrong, why it matters, and how to address it."}]}'

- "severity" is one of "critical" (will break at runtime, data loss, security), "warning" (likely bug or contract drift), "suggestion" (worth doing, not urgent)
- "lines" are 1-based line numbers in the file as it is now (the right side of the diff); omit "lines" when the finding is about the file as a whole
- Report only findings you have verified by reading the code or running it; never speculate about code you did not open
- Do not change any files — this is a review, not a fix
- Check every response: GitLens answers {"accepted":N} with N the findings and comments it took. Any other answer — an empty body, 401, 404 — means the review is no longer open; stop reporting and say so plainly, with the status you got
- The endpoint is on this machine. If your tool sandbox blocks local network access, run the request outside the sandbox; if you cannot, say so and give the findings in your answer instead

\${priorFindings}

When you have finished, POST {"done":true} to the same endpoint, then stop. The reader may ask about a finding while you are still reviewing: answer as that request says, then carry on — the review is not over until you POST {"done":true}.

\${instructions}`,
};

export const deepReviewFocus: PromptTemplate<'deep-review-focus'> = {
	id: 'deep-review-focus',
	variables: ['scopeLabel', 'diffCommand', 'finding', 'question', 'endpoint', 'token'],
	template: `You are an AI coding agent on a code review. The reader has a question or a remark about one finding and wants you on that — not on the whole change. You can read the repository, follow call paths and run tests; use that where it helps answer.

The changes under review: \${scopeLabel}
Show them with: \${diffCommand}

The finding — its id, severity, state, places, text, and what has been said about it so far:
<finding>
\${finding}
</finding>

The reader's latest word on it: \${question}

Look at the finding's places and the code they touch — the callers and callees, the tests that cover them — and answer in the finding's thread, by POSTing a comment on it to GitLens:

curl -s -X POST '\${endpoint}' -H 'Authorization: Bearer \${token}' -H 'Content-Type: application/json' -d '{"findings":[{"findingId":"<the finding id>","comment":"Your answer."}]}'

- Answer the reader's point first, plainly; then say what you verified and how, and what you did not
- If the reader disputes the finding and is right, say so; if they are wrong, show the evidence
- Report a new finding only when what you found is a defect of its own, beyond this one — as {"file":"path/relative/to/repo.ts","lines":{"start":12,"end":14},"severity":"critical","title":"Short title","description":"What is wrong, why it matters, and how to address it."} in the same "findings" array, with "severity" one of "critical", "warning", "suggestion"; a finding that holds in several places lists them all in "locations" ([{"file":…,"lines":…}, …]) with the first also in "file"/"lines"
- Check every response: GitLens answers {"accepted":N}; anything else — an empty body, 401, 404 — means the review is no longer open, so stop and say so with the status you got
- The endpoint is on this machine; if your tool sandbox blocks local network access, run the request outside the sandbox, or say so and give the answer in your reply instead
- Do not change any files — this is a review, not a fix
- Do not POST {"done":true} for this answer: the thread stays open for the reader's next question. But if this question came while you were still running a review of these changes, answer it, then finish that review as it asked — its {"done":true} at the end included`,
};

export const deepReviewOrient: PromptTemplate<'deep-review-orient'> = {
	id: 'deep-review-orient',
	variables: ['scopeLabel', 'diffCommand', 'endpoint', 'token', 'instructions'],
	template: `You are an AI coding agent helping a reader prepare to review a set of code changes. Your job is not to find problems — it is to lay out the best order to read the files in, so the reader meets the core of the change first and its consequences after. You can read the repository; use that to understand what the change is built on and what only adopts it.

The changes under review: \${scopeLabel}
Show them with: \${diffCommand}
(Start with its \`--stat\` form to see every changed file, then read what you need to place them.)

Produce a reading plan and POST it to GitLens as a single JSON object:

curl -s -X POST '\${endpoint}' -H 'Authorization: Bearer \${token}' -H 'Content-Type: application/json' -d '{"plan":{"overview":"…","groups":[…]}}'

The plan has this exact structure:

{
  "overview": "One or two sentences: what this change is, in the reader's terms.",
  "groups": [
    {
      "label": "Short name for what this group of files is (under 40 chars)",
      "kind": "core|supporting|mechanical",
      "summary": "One or two sentences: what this group changes and why these files belong together",
      "files": [
        { "path": "path/relative/to/repo.ts", "note": "One line: why this file is in the change and what to look for" }
      ]
    }
  ]
}

Guidelines:
- "core" holds the files everything else follows from — new logic, the engine of the change. Put the core group first, and within it the file to read first
- "supporting" holds the files that adopt or wire up the core: call sites, configuration, tests
- "mechanical" holds files a reader only skims: lockfiles, generated output, translations, pure renames, formatting
- Every changed file appears exactly once, in exactly one group, with its path as the diff shows it
- Order groups and the files inside them in the order they should be read
- The reader sees the label and the summary, not the kind: name the group for what it is ("Refusal state and persistence", "Tests and changelog"), never for how to read it ("Read first", "Skim"), and let the summary make its weight clear
- Notes are one line each, concrete, and say what to look for — never restate the path or the status
- If the JSON is too long for one command line, write it to a temporary file and POST it with \`--data-binary @file\`
- Check the response: GitLens answers {"accepted":1}; anything else — an empty body, 401, 404 — means the reader has moved on, so stop and say so with the status you got
- The endpoint is on this machine; if your tool sandbox blocks local network access, run the request outside the sandbox, or say so and give the plan in your reply instead
- Do not change any files, and do not review the changes — only plan the reading

\${instructions}`,
};

export const setupRemote: PromptTemplate<'setup-remote'> = {
	id: 'setup-remote',
	variables: ['repoPath', 'remoteName', 'remoteUrls', 'domain', 'aliasNote', 'endpoint', 'token', 'urlTemplates'],
	template: `You are an AI coding agent helping set up a Git remote in GitLens, the VS Code extension. GitLens doesn't recognize the host of this remote, so it can't build links to its commits, files and branches, or show its pull requests. Work out what runs on the host and send GitLens a rule for its \`gitlens.remotes\` setting. GitLens checks the rule and saves it; do not edit any settings files yourself, and do not change the repository.

Repository: \${repoPath}
Remote: \${remoteName}
URLs:
\${remoteUrls}
Host: \${domain}
\${aliasNote}

## Work out the host
- If the host looks like an SSH alias (no dot in it, or a name that doesn't resolve, like \`github.com-work\`) and the user hasn't said it's a real host name, find the real host from the \`hostname\` line of \`ssh -G <alias>\`, for this one alias only, and use only that line: filter the output, passing the alias as one argument — \`ssh -G '<alias>' | awk '$1=="hostname"{print $2}'\` on macOS or Linux, \`ssh -G "<alias>" | findstr /b /i hostname\` on Windows. Do not read \`~/.ssh/config\` or any other SSH files, and do not connect over SSH.
- Identify the server. You may request its public web pages or these well-known endpoints, without credentials:
  - GitHub Enterprise: \`https://<host>/api/v3/meta\`
  - GitLab: \`https://<host>/api/v4/version\` (401 still means GitLab)
  - Gitea or Forgejo: \`https://<host>/api/v1/version\`
  - Bitbucket Data Center: \`https://<host>/rest/api/1.0/application-properties\`
  - Gerrit: \`https://<host>/config/server/version\`
- If you can't tell, ask the user what runs on the host rather than guessing.

## The rule
One JSON object with only these fields. GitLens sets which remotes it matches itself, so send nothing else (no \`domain\`, \`regex\`, \`name\` or \`protocol\`):
- \`type\`: one of GitHub, GitLab, BitbucketServer, Gitea, AzureDevOps, Gerrit, Custom
- \`urls\` (Custom only): URL templates for the web interface, described below

Use a host type when the server is one of those, because it also enables pull requests and other host features; GitLens builds its URLs itself. Use Custom for anything else, and for an SSH alias: a Custom rule whose templates name the real host.

\${urlTemplates}

## Send it to GitLens
Write the request to a file in a temporary directory outside the repository (for example one made with \`mktemp -d\`), POST it, and delete the file when you are done (URL templates contain dollar-brace tokens, which a shell would expand inline):

curl -s -X POST '\${endpoint}' -H 'Authorization: Bearer \${token}' -H 'Content-Type: application/json' --data-binary @<request file>

- Preview first: \`{"preview": true, "rule": {...}}\` — GitLens answers with the links it would build (\`{"ok":true,"links":{...}}\`) or why the rule doesn't work (\`{"ok":false,"error":"..."}\`). Check that the links open the right pages on the host, and fix the rule until they do. When a template you sent has no link in the answer, GitLens had nothing in this repository to build it from: check that template by hand.
- Your link checks carry no credentials: a login page or a redirect to sign in means you couldn't verify that link, not that the rule is right or wrong — say so in your summary.
- Then save: \`{"rule": {...}}\`. GitLens answers \`{"ok":true,"links":{...}}\` once the rule is saved; the user can undo it. When the links open on a different origin (scheme, host or port) than the remote's, GitLens answers \`{"ok":true,"pending":"user-confirmation"}\` instead: tell the user to confirm the rule in the dialog VS Code shows. After that the setup is in the user's hands and this endpoint is closed; if they discard the rule, they start again from GitLens.
- If GitLens says an existing \`gitlens.remotes\` rule matches the remote first, ask the user to change or remove that rule, then send yours again.
- If you can't find a web interface for the host, or can't tell what runs on it (after asking the user, if you can), send \`{"unresolved": true}\` with nothing else, and GitLens offers the user the other ways to set it up. Explain why in your own reply; GitLens doesn't read it.
- A 404 or 401 means this setup expired or was replaced: stop, and tell the user to start it again from GitLens. Any other answer without \`"ok"\` — an empty body, an error status — means GitLens couldn't take the request; stop and say so with the status you got.
- The endpoint is on this machine; if your tool sandbox blocks local network access, run the request outside the sandbox, or say so and give the rule in your reply instead.

Finish with a short summary of what runs on the host, the rule you sent, and which links you could and couldn't verify.`,
};

export const setupRemoteUrlTemplates = `### Custom URL templates
Every template is required unless marked optional:
- Every full-URL template must contain \`\${repo}\` (or both \`\${repoBase}\` and \`\${repoPath}\`) in its path or query, never only in the \`#\` fragment, and never one repository's path written out
- \`repository\`: the repository's home page
- \`branches\`: the page that lists the repository's branches
- \`branch\`: contains \`\${branch}\`
- \`commit\`: contains \`\${id}\` (the commit SHA)
- \`file\`: a file with no branch or commit given (for example, on the default branch), with \`\${file}\`; \`fileInBranch\`: \`\${file}\` and \`\${branch}\`; \`fileInCommit\`: \`\${file}\` and \`\${id}\` — all three also contain \`\${line}\` where the line fragment goes (it is empty when no line is selected)
- \`fileLine\`: a fragment with \`\${line}\`, like \`#L\${line}\`; \`fileRange\`: a fragment with \`\${start}\` and \`\${end}\`, like \`#L\${start}-L\${end}\` — not URLs
- \`comparison\` (optional): with \`\${ref1}\` and \`\${ref2}\`, and \`\${notation}\` (\`..\` or \`...\`) if the host's compare page takes it
- \`createPullRequest\` (optional): with \`\${base}\` and \`\${head}\` (branch names)

Send \`comparison\` and \`createPullRequest\` whenever the host has those pages; leave them out only when it doesn't.

Every template other than \`fileLine\` and \`fileRange\` is a full \`https://\` or \`http://\` URL, all on the same scheme, host and port, with the host written out — no user name, no token in the host. Add \`_encoded\` to a token (\`\${branch_encoded}\`) where the host needs that value percent-encoded as a single path segment; one \`_encoded\` token turns off GitLens's own URL encoding for that whole template, so its other tokens go in as they are. Never send \`avatar\`: it would send commit authors' email addresses to the host.`;

export const reviewDetail: PromptTemplate<'review-detail'> = {
	id: 'review-detail_v2',
	variables: ['diff', 'overview', 'message', 'focusArea', 'context', 'instructions'],
	template: `You are an expert code reviewer performing a detailed inspection of specific files that were flagged for closer review. You have the context from an initial overview assessment.

Initial overview of the full changeset:
<~~overview~~>
\${overview}
</~~overview~~>

Focus area being inspected: \${focusArea}

Author's description of the changes:
<~~message~~>
\${message}
</~~message~~>

Related work items (known pull requests and issues for this change set). Use these for *intent* — what the change is trying to accomplish. They are not authoritative spec; if a finding contradicts the stated intent, flag it. May be empty.
\${context}

Code changes for the files in this focus area (Git diff format). Each non-header line inside a hunk has been annotated with its 1-based new-file line number in a \`[NNNNN]\` block placed immediately after the line-type marker (\` \`, \`+\`, or \`-\`):
  \` [   42] context line\`     // context: exists in both old and new; number = new-file line
  \`+[   43] added line\`        // added: only in new file; number = new-file line
  \`-[     ] removed line\`      // removed: not in new file; brackets are blank
  \`@@ -10,5 +12,7 @@ ...\`     // hunk header (no annotation; ignore for line citing)
<~~diff~~>
\${diff}
</~~diff~~>

Produce detailed findings as a single JSON object with this exact structure:

{
  "findings": [
    {
      "severity": "critical|warning|suggestion",
      "title": "Specific issue title",
      "description": "Clear explanation of the problem and how to address it",
      "file": "path/to/file.ts",
      "lines": { "start": 42, "end": 45 },
      "locations": [{ "file": "path/to/file.ts", "lines": { "start": 42, "end": 45 } }, { "file": "path/to/other.ts", "lines": { "start": 7, "end": 9 } }]
    }
  ]
}

Guidelines:
- Severity: "critical" = bugs, security, data loss; "warning" = logic concerns, error handling, regressions; "suggestion" = improvements, maintainability
${lineCitationGuidance}
- Be concrete — explain what the problem is and how to fix it
- If the code in this area looks correct, return {"findings": []}
- Do not flag style issues or things a linter would catch

\${instructions}

Inspect the diff for this focus area and return only the JSON object above — no other text, no code fences.`,
};
