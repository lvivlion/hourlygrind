// Cloudflare Pages Function — /api/sync
// Handles all workout data sync via WORKOUT_KV

export async function onRequest(context) {
  const { request, env } = context;
  const KV = env.WORKOUT_KV;

  // CORS headers
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    if (request.method === 'GET') {
      return await handleGet(request, KV, corsHeaders);
    } else if (request.method === 'POST') {
      return await handlePost(request, KV, corsHeaders);
    }
    return json({ error: 'Method not allowed' }, 405, corsHeaders);
  } catch (err) {
    console.error('API Error:', err);
    return json({ error: 'Internal server error' }, 500, corsHeaders);
  }
}

async function handleGet(request, KV, cors) {
  const url = new URL(request.url);
  const action = url.searchParams.get('action');
  const userId = url.searchParams.get('userId');
  const date = url.searchParams.get('date');
  const identifier = url.searchParams.get('identifier');

  // Lookup userId by email/phone identifier
  if (action === 'lookup' && identifier) {
    const hash = await sha256(identifier.toLowerCase().trim());
    const mapping = await KV.get(`ident:${hash}`, 'json');
    if (mapping) {
      return json({ found: true, userId: mapping.userId, identifier: mapping.identifier }, 200, cors);
    }
    return json({ found: false }, 200, cors);
  }

  // Platform stats
  if (action === 'stats') {
    try {
      const identList = await KV.list({ prefix: 'ident:' });
      const totalUsers = identList.keys.length;

      // Count total workouts
      const workoutList = await KV.list({ prefix: 'user:' });
      let totalWorkouts = 0;
      let totalReps = 0;
      let exerciseCounts = {};

      // Sample first 50 workout entries for stats
      const sampleKeys = workoutList.keys.slice(0, 50);
      for (const key of sampleKeys) {
        if (key.name.includes(':workout_')) {
          totalWorkouts++;
          try {
            const data = await KV.get(key.name, 'json');
            if (data) {
              Object.keys(data).forEach(k => {
                if (k.startsWith('hour_')) {
                  Object.keys(data[k]).forEach(ex => {
                    if (ex === 'custom') return;
                    const arr = data[k][ex];
                    if (Array.isArray(arr)) {
                      const completed = arr.filter(Boolean).length;
                      const mult = data.settings?.[ex] || 10;
                      totalReps += completed * mult;
                      exerciseCounts[ex] = (exerciseCounts[ex] || 0) + completed * mult;
                    }
                  });
                }
              });
            }
          } catch (e) { /* skip bad entries */ }
        }
      }

      return json({
        totalUsers,
        totalWorkoutDays: totalWorkouts,
        totalReps,
        exerciseCounts,
        sampledEntries: sampleKeys.length,
        totalKvKeys: workoutList.keys.length,
      }, 200, cors);
    } catch (e) {
      console.error('Stats error:', e);
      return json({ totalUsers: 0, totalWorkoutDays: 0, totalReps: 0, exerciseCounts: {} }, 200, cors);
    }
  }

  // List all history dates for a user
  if (action === 'list' && userId) {
    try {
      const prefix = `user:${userId}:workout_`;
      const list = await KV.list({ prefix });

      const history = [];
      for (const key of list.keys) {
        try {
          const data = await KV.get(key.name, 'json');
          const parts = key.name.split(':');
          const dateKey = parts[parts.length - 1];
          const dateMatch = dateKey.match(/workout_(\d{4})_(\d{2})_(\d{2})/);
          if (dateMatch) {
            const dateStr = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
            history.push({ dateStr, data });
          }
        } catch (e) { /* skip corrupt entries */ }
      }

      return json({ history }, 200, cors);
    } catch (e) {
      console.error('List error:', e);
      // Return empty history instead of error
      return json({ history: [] }, 200, cors);
    }
  }

  // Fetch daily workout data
  if (userId && date) {
    const key = `user:${userId}:${date}`;
    const data = await KV.get(key, 'json');
    if (data) {
      return json(data, 200, cors);
    }
    return json({}, 200, cors);
  }

  return json({ error: 'Missing parameters' }, 400, cors);
}

async function handlePost(request, KV, cors) {
  const body = await request.json();

  // Register email/phone → userId mapping
  if (body.action === 'register') {
    const { identifier, userId } = body;
    if (!identifier || !userId) {
      return json({ error: 'Missing identifier or userId' }, 400, cors);
    }

    const hash = await sha256(identifier.toLowerCase().trim());
    await KV.put(`ident:${hash}`, JSON.stringify({
      userId,
      identifier: identifier.toLowerCase().trim(),
      createdAt: new Date().toISOString(),
    }));

    return json({ success: true }, 200, cors);
  }

  // Delete user mapping completely
  if (body.action === 'deleteAccount') {
    const { identifier } = body;
    if (!identifier) {
      return json({ error: 'Missing identifier' }, 400, cors);
    }
    const hash = await sha256(identifier.toLowerCase().trim());
    await KV.delete(`ident:${hash}`);
    return json({ success: true }, 200, cors);
  }

  // Save daily workout data
  const { userId, date, state } = body;
  if (!userId || !date || !state) {
    return json({ error: 'Missing userId, date, or state' }, 400, cors);
  }

  const key = `user:${userId}:${date}`;
  await KV.put(key, JSON.stringify(state));

  return json({ success: true }, 200, cors);
}

// Utility: SHA-256 hash
async function sha256(message) {
  const msgBuffer = new TextEncoder().encode(message);
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// Utility: JSON response
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
}
