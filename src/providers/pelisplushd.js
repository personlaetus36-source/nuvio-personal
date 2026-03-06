// Pelisplushd / embed69 Scraper for Nuvio Local Scrapers
// Ported from CloudStream Kotlin extension by Phisher98
// Source: https://embed69.org/f/{imdbId} (movies) or https://embed69.org/f/{imdbId}-{season}x0{episode} (TV)

const cheerio = require('cheerio-without-node-native');

const MAIN_URL = 'https://embed69.org';

const TMDB_API_KEY = '1865f43a0549ca50d341dd9ab8b29f49';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';

const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Referer': `${MAIN_URL}/`,
};

// =================================================================================
// UTILITY
// =================================================================================

function capitalize(str) {
    if (!str) return str;
    return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

// =================================================================================
// TMDB
// =================================================================================

/**
 * Get the IMDB ID for a TMDB title (movies or TV shows need IMDB ID for embed69).
 */
function getImdbId(tmdbId, mediaType) {
    const endpoint = mediaType === 'movie'
        ? `/movie/${tmdbId}/external_ids`
        : `/tv/${tmdbId}/external_ids`;

    return fetch(`${TMDB_BASE_URL}${endpoint}?api_key=${TMDB_API_KEY}`)
        .then(r => r.ok ? r.json() : null)
        .then(data => data?.imdb_id ?? null)
        .catch(() => null);
}

/**
 * Get title and year from TMDB for stream labeling.
 */
function getTmdbInfo(tmdbId, mediaType) {
    const endpoint = mediaType === 'movie'
        ? `/movie/${tmdbId}`
        : `/tv/${tmdbId}`;

    return fetch(`${TMDB_BASE_URL}${endpoint}?api_key=${TMDB_API_KEY}`)
        .then(r => r.ok ? r.json() : null)
        .then(data => {
            if (!data) return { title: 'Unknown', year: null };
            const title = data.title || data.name || 'Unknown';
            const releaseDate = data.release_date || data.first_air_date || '';
            const year = releaseDate ? releaseDate.split('-')[0] : null;
            return { title, year };
        })
        .catch(() => ({ title: 'Unknown', year: null }));
}

// =================================================================================
// EMBED69 SCRAPER
// =================================================================================

/**
 * Fetch embed page and extract encrypted link groups from the dataLink variable.
 */
function fetchDataLinks(iframeUrl) {
    return fetch(iframeUrl, { headers: HEADERS })
        .then(r => r.ok ? r.text() : null)
        .then(html => {
            if (!html) return null;
            const $ = cheerio.load(html);

            // Find the <script> block that contains `dataLink = [...]`
            let jsonString = null;
            $('script').each((_, el) => {
                const content = $(el).html() || '';
                if (content.includes('dataLink')) {
                    const match = content.match(/dataLink\s*=\s*(\[[\s\S]*?\]);/);
                    if (match) {
                        jsonString = match[1];
                        return false; // break
                    }
                }
            });

            return jsonString;
        })
        .catch(() => null);
}

/**
 * Decrypt a batch of embed links via the embed69 API.
 * Returns the list of decrypted direct stream URLs.
 */
function decryptLinks(encryptedLinks) {
    if (!encryptedLinks || encryptedLinks.length === 0) return Promise.resolve([]);

    return fetch(`${MAIN_URL}/api/decrypt`, {
        method: 'POST',
        headers: {
            ...HEADERS,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ links: encryptedLinks }),
    })
        .then(r => r.ok ? r.json() : null)
        .then(data => {
            if (!data?.success || !Array.isArray(data.links)) return [];
            return data.links.map(item => item.link).filter(Boolean);
        })
        .catch(() => []);
}

// =================================================================================
// MAIN
// =================================================================================

/**
 * Main scraping function for Pelisplushd / embed69.
 *
 * @param {string|number} tmdbId  - TMDB ID of the content
 * @param {string}        mediaType - 'movie' or 'tv'
 * @param {number|null}   season  - Season number (TV only)
 * @param {number|null}   episode - Episode number (TV only)
 * @returns {Promise<Array>}       - Array of stream objects
 */
function getStreams(tmdbId, mediaType = 'movie', season = null, episode = null) {
    return Promise.all([
        getImdbId(tmdbId, mediaType),
        getTmdbInfo(tmdbId, mediaType),
    ]).then(([imdbId, mediaInfo]) => {
        if (!imdbId) {
            console.warn('[Pelisplushd] Could not resolve IMDB ID for TMDB:', tmdbId);
            return [];
        }

        // Build the embed URL (mirrors CloudStream Kotlin logic)
        const iframeUrl = (season == null)
            ? `${MAIN_URL}/f/${imdbId}`
            : `${MAIN_URL}/f/${imdbId}-${season}x${String(episode).padStart(2, '0')}`;

        console.log('[Pelisplushd] Fetching:', iframeUrl);

        return fetchDataLinks(iframeUrl).then(jsonString => {
            if (!jsonString) {
                console.warn('[Pelisplushd] dataLink not found in response');
                return [];
            }

            let dataLinkArray;
            try {
                dataLinkArray = JSON.parse(jsonString);
            } catch (e) {
                console.error('[Pelisplushd] Failed to parse dataLink JSON:', e.message);
                return [];
            }

            // Group encrypted links by language, then decrypt in parallel
            const languageGroups = [];

            for (const group of dataLinkArray) {
                const language = group.video_language || 'Unknown';
                const embeds = group.sortedEmbeds || [];

                const encryptedLinks = embeds
                    .map(embed => embed.link)
                    .filter(link => link && link.trim() !== '');

                if (encryptedLinks.length > 0) {
                    languageGroups.push({ language, encryptedLinks });
                }
            }

            if (languageGroups.length === 0) {
                console.warn('[Pelisplushd] No embed links found');
                return [];
            }

            // Decrypt all language groups in parallel
            return Promise.all(
                languageGroups.map(({ language, encryptedLinks }) =>
                    decryptLinks(encryptedLinks).then(decryptedUrls => ({ language, decryptedUrls }))
                )
            ).then(results => {
                const streams = [];

                for (const { language, decryptedUrls } of results) {
                    const langLabel = capitalize(language);

                    for (const url of decryptedUrls) {
                        if (!url) continue;

                        // Build a descriptive title for the stream
                        let streamTitle;
                        if (mediaType === 'tv' && season != null && episode != null) {
                            streamTitle = `${mediaInfo.title} S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
                        } else if (mediaInfo.year) {
                            streamTitle = `${mediaInfo.title} (${mediaInfo.year})`;
                        } else {
                            streamTitle = mediaInfo.title;
                        }

                        streams.push({
                            name: `⌜ Pelisplushd ⌟ | ${langLabel}`,
                            title: streamTitle,
                            url,
                            quality: '1080p',
                            provider: 'Pelisplushd',
                            headers: HEADERS,
                        });
                    }
                }

                console.log(`[Pelisplushd] Found ${streams.length} streams`);
                return streams;
            });
        });
    }).catch(err => {
        console.error('[Pelisplushd] Scraping error:', err.message);
        return [];
    });
}

// =================================================================================
// EXPORT
// =================================================================================

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { getStreams };
} else {
    global.getStreams = { getStreams };
}
