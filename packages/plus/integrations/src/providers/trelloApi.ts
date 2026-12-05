export const trelloBaseUrl = 'https://api.trello.com';

export function getTrelloAuthHeaders(appKey: string, token: string): Record<string, string> {
	return {
		Authorization: `OAuth oauth_consumer_key="${appKey}", oauth_token="${token}"`,
	};
}
