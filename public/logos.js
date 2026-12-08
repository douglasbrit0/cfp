// Team logos, served by ESPN's image CDN (dark-background versions to suit the site's theme).
// Teams are matched by the name entered on the admin page. A team that isn't listed shows no logo.
// To add one, find the school's ESPN team id (the number in its espn.com team page URL).

const ESPN_IDS = {
  'georgia': 61,
  'utah': 254,
  'notre dame': 87,
  'wake forest': 154,
  'texas': 251,
  'tennessee': 2633,
  'miami': 2390,
  'miami (fl)': 2390,
  'miami (fla.)': 2390,
  'miami (fla)': 2390,
  'miami hurricanes': 2390,
  'byu': 252,
  'brigham young': 252,
  'indiana': 84,
  'texas tech': 2641,
  'iowa': 2294,
  'boise state': 68,
  'boise st.': 68,
};

const key = (name) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** URL of a team's logo at the given pixel size, or null if the team isn't known. */
export function logoUrl(name, size = 80) {
  const id = ESPN_IDS[key(name)];
  if (!id) return null;
  return `https://a.espncdn.com/combiner/i?img=/i/teamlogos/ncaa/500-dark/${id}.png&h=${size}&w=${size}`;
}
