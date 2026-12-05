const http = require('http');
const https = require('https');
const zlib = require('zlib');
const {
    ACCUWEATHER_API_KEY,
    ACCUWEATHER_BASE_URL,
    OPENWEATHER_API_KEY,
    OPENWEATHER_ONECALL_URL,
    OPENWEATHER_GEOCODING_URL,
    OPENWEATHER_EXCLUDE,
    OPENWEATHER_DAILY_LIMIT,
    WEATHERAPI_API_KEY,
    WEATHERAPI_BASE_URL
} = require('../config');
const {releaseWeatherProviderUsage, reserveWeatherProviderUsage} = require('../history');
const {logger} = require('../logger');

const locationKeyCache = new Map();
const openWeatherLocationCache = new Map();
const BAKU_KEY = '27103';
const BAKU_COORDS = {
    name: 'Baku',
    country: 'AZ',
    lat: 40.4093,
    lon: 49.8671
};
let preferredAccuweatherAuth = null;

function appendApiKey(url) {
    const parsed = new URL(url);
    parsed.searchParams.set('apikey', ACCUWEATHER_API_KEY);
    return parsed.toString();
}

function appendQuery(url, params) {
    const parsed = new URL(url);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== '') {
            parsed.searchParams.set(key, String(value));
        }
    }
    return parsed.toString();
}

function safeUrl(url) {
    try {
        const parsed = new URL(url);
        for (const param of ['apikey', 'appid', 'key']) {
            if (parsed.searchParams.has(param)) {
                parsed.searchParams.set(param, '[redacted]');
            }
        }
        return parsed.toString();
    } catch {
        let text = String(url || '');
        for (const secret of [ACCUWEATHER_API_KEY, OPENWEATHER_API_KEY, WEATHERAPI_API_KEY]) {
            if (secret) text = text.replace(secret, '[redacted]');
        }
        return text;
    }
}

async function readResponseBody(res) {
    const chunks = [];
    for await (const chunk of res) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
    try {
        if (encoding.includes('gzip')) return zlib.gunzipSync(body).toString('utf8');
        if (encoding.includes('br')) return zlib.brotliDecompressSync(body).toString('utf8');
        if (encoding.includes('deflate')) return zlib.inflateSync(body).toString('utf8');
    } catch (err) {
        logger.warn(`[WEATHER] Failed to decompress AccuWeather response: ${err.message}`);
    }
    return body.toString('utf8');
}

async function httpGet(url, headers) {
    const client = url.startsWith('https://') ? https : http;
    return new Promise((resolve, reject) => {
        client.get(url, {headers}, resolve).on('error', reject);
    });
}

async function getJson(url, label) {
    const result = await getJsonResponse(url, label);
    return result.ok ? result.data : null;
}

async function getJsonResponse(url, label) {
    try {
        const res = await httpGet(url, {Accept: 'application/json'});
        const data = await readResponseBody(res);
        if (res.statusCode === 200) {
            return {
                ok: true,
                statusCode: res.statusCode,
                data: JSON.parse(data)
            };
        }
        logger.warn(`[WEATHER] ${label} returned ${res.statusCode}: ${data.substring(0, 240)}`);
        return {
            ok: false,
            statusCode: res.statusCode,
            body: data
        };
    } catch (err) {
        logger.warn(`[WEATHER] ${label} failed for ${safeUrl(url)}: ${err.message}`);
        return {
            ok: false,
            error: err
        };
    }
}

function shouldRetryWithQueryKey(statusCode) {
    return statusCode === 400 || statusCode === 401 || statusCode === 403;
}

async function accuweatherGetJson(url, label) {
    let attempts = [
        {
            url,
            auth: 'bearer',
            headers: {
                Authorization: `Bearer ${ACCUWEATHER_API_KEY}`,
                Accept: 'application/json'
            }
        },
        {
            url: appendApiKey(url),
            auth: 'query',
            headers: {
                Accept: 'application/json'
            }
        }
    ];
    if (preferredAccuweatherAuth) {
        attempts = attempts.sort((a, b) =>
            a.auth === preferredAccuweatherAuth ? -1 : b.auth === preferredAccuweatherAuth ? 1 : 0
        );
    }

    for (let i = 0; i < attempts.length; i++) {
        const attempt = attempts[i];
        try {
            const res = await httpGet(attempt.url, attempt.headers);
            const data = await readResponseBody(res);
            if (res.statusCode === 200) {
                preferredAccuweatherAuth = attempt.auth;
                return JSON.parse(data);
            }
            logger.warn(
                `[WEATHER] AccuWeather ${label} ${attempt.auth} auth returned ${res.statusCode}: ${data.substring(0, 200)}`
            );
            if (shouldRetryWithQueryKey(res.statusCode) && attempts.some((a, index) => index > i))
                continue;
            return null;
        } catch (err) {
            logger.warn(
                `[WEATHER] AccuWeather ${label} ${attempt.auth} auth failed for ${safeUrl(attempt.url)}: ${err.message}`
            );
            if (attempts.some((a, index) => index > i)) continue;
            return null;
        }
    }
    return null;
}

async function accuweatherSearch(city) {
    const url = `${ACCUWEATHER_BASE_URL}/locations/v1/cities/search?q=${encodeURIComponent(city)}&language=az&details=false`;
    try {
        const results = await accuweatherGetJson(url, 'location search');
        return results?.[0]?.Key || null;
    } catch (err) {
        logger.warn(`[WEATHER] AccuWeather location search parse failed: ${err.message}`);
        return null;
    }
}

async function accuweatherCurrent(locationKey) {
    const url = `${ACCUWEATHER_BASE_URL}/currentconditions/v1/${locationKey}?language=az&details=true`;
    try {
        const arr = await accuweatherGetJson(url, 'current conditions');
        return arr?.[0] || null;
    } catch (err) {
        logger.warn(`[WEATHER] AccuWeather current conditions parse failed: ${err.message}`);
        return null;
    }
}

async function accuweatherForecast(locationKey) {
    const url = `${ACCUWEATHER_BASE_URL}/forecasts/v1/daily/1day/${locationKey}?language=az&details=false&metric=true`;
    try {
        return await accuweatherGetJson(url, 'daily forecast');
    } catch (err) {
        logger.warn(`[WEATHER] AccuWeather daily forecast parse failed: ${err.message}`);
        return null;
    }
}

async function accuweatherHourly(locationKey) {
    const url = `${ACCUWEATHER_BASE_URL}/forecasts/v1/hourly/12hour/${locationKey}?language=az&details=true&metric=true`;
    try {
        return await accuweatherGetJson(url, 'hourly forecast');
    } catch (err) {
        logger.warn(`[WEATHER] AccuWeather hourly forecast parse failed: ${err.message}`);
        return null;
    }
}

function isBaku(city) {
    return /^baku(?:,\s*azerbaijan)?$/i.test(String(city || '').trim());
}

function displayLocationName(location, fallback) {
    const parts = [location?.name || fallback, location?.region, location?.country].filter(Boolean);
    return [...new Set(parts)].join(', ');
}

function formatUnixTime(seconds, timeZone) {
    if (!Number.isFinite(Number(seconds))) return '';
    return new Intl.DateTimeFormat('az-AZ', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    }).format(new Date(Number(seconds) * 1000));
}

function formatNumber(value, digits = 0) {
    const number = Number(value);
    if (!Number.isFinite(number)) return null;
    return number.toFixed(digits).replace(/\.0+$/, '');
}

async function openWeatherLocation(city) {
    const clean = city.trim();
    if (isBaku(clean)) return BAKU_COORDS;
    const cacheKey = clean.toLowerCase();
    if (openWeatherLocationCache.has(cacheKey)) {
        return openWeatherLocationCache.get(cacheKey);
    }
    const url = appendQuery(OPENWEATHER_GEOCODING_URL, {
        q: clean,
        limit: 1,
        appid: OPENWEATHER_API_KEY
    });
    const results = await getJson(url, 'OpenWeather geocoding');
    const location = Array.isArray(results) ? results[0] : null;
    if (!location?.lat || !location?.lon) return null;
    openWeatherLocationCache.set(cacheKey, location);
    return location;
}

function formatOpenWeather(city, location, data) {
    const current = data?.current;
    if (!current) return null;
    const daily = data.daily?.[0];
    const hourly = (data.hourly || []).slice(0, 6);
    const desc = current.weather?.[0]?.description || current.weather?.[0]?.main || '';
    const temp = formatNumber(current.temp);
    const feels = formatNumber(current.feels_like);
    const humidity = current.humidity;
    const windKmh = formatNumber(Number(current.wind_speed || 0) * 3.6);
    const display = displayLocationName(location, city);
    let result = `🌤 ${display}: ${desc}, ${temp}°C`;
    if (feels !== null && feels !== temp) result += ` (hiss ${feels}°C)`;
    if (humidity !== undefined) result += `, rütubət ${humidity}%`;
    if (windKmh !== null) result += `, külək ${windKmh} km/s`;
    if (daily) {
        const min = formatNumber(daily.temp?.min);
        const max = formatNumber(daily.temp?.max);
        const summary = daily.summary || daily.weather?.[0]?.description || '';
        if (min !== null && max !== null) result += ` | Gün ərzində: ${min}°C - ${max}°C`;
        if (summary) result += `. ${summary}`;
    }
    if (hourly.length > 0) {
        const hours = hourly
            .map((h) => {
                const time = formatUnixTime(h.dt, data.timezone);
                const hTemp = formatNumber(h.temp);
                const icon = h.weather?.[0]?.description || '';
                const rain =
                    Number.isFinite(Number(h.pop)) && Number(h.pop) > 0
                        ? ` 🌧${Math.round(Number(h.pop) * 100)}%`
                        : '';
                return `${time} ${icon} ${hTemp}°C${rain}`.trim();
            })
            .join('; ');
        if (hours) result += `\n📅 Növbəti saatlar: ${hours}`;
    }
    return `${result}. (OpenWeather)`;
}

async function openWeather(city) {
    if (!OPENWEATHER_API_KEY) return null;
    const location = await openWeatherLocation(city);
    if (!location) return null;
    const usage = reserveWeatherProviderUsage('openweather_onecall', OPENWEATHER_DAILY_LIMIT);
    if (!usage.allowed) {
        logger.warn(
            `[WEATHER] OpenWeather One Call daily local limit reached (${OPENWEATHER_DAILY_LIMIT}); skipping`
        );
        return null;
    }
    const url = appendQuery(OPENWEATHER_ONECALL_URL, {
        lat: location.lat,
        lon: location.lon,
        exclude: OPENWEATHER_EXCLUDE,
        units: 'metric',
        lang: 'az',
        appid: OPENWEATHER_API_KEY
    });
    const response = await getJsonResponse(url, 'OpenWeather One Call');
    if (!response.ok) {
        releaseWeatherProviderUsage('openweather_onecall', usage.date);
        if (response.statusCode === 401) {
            logger.warn(
                '[WEATHER] OpenWeather One Call rejected the configured key/subscription; check that this exact API key is attached to the One Call by Call plan'
            );
        }
        return null;
    }
    logger.info(
        `[WEATHER] OpenWeather One Call usage ${usage.count}/${OPENWEATHER_DAILY_LIMIT} for ${usage.date}`
    );
    return formatOpenWeather(city, location, response.data);
}

function formatWeatherApi(city, data) {
    const current = data?.current;
    if (!current) return null;
    const location = data.location || {};
    const day = data.forecast?.forecastday?.[0]?.day;
    const hours = (data.forecast?.forecastday?.[0]?.hour || [])
        .filter((h) => new Date(h.time).getTime() > Date.now())
        .slice(0, 6);
    const desc = current.condition?.text || '';
    const temp = formatNumber(current.temp_c);
    const feels = formatNumber(current.feelslike_c);
    const humidity = current.humidity;
    const wind = formatNumber(current.wind_kph);
    let result = `🌤 ${displayLocationName(location, city)}: ${desc}, ${temp}°C`;
    if (feels !== null && feels !== temp) result += ` (hiss ${feels}°C)`;
    if (humidity !== undefined) result += `, rütubət ${humidity}%`;
    if (wind !== null) result += `, külək ${wind} km/s`;
    if (day) {
        const min = formatNumber(day.mintemp_c);
        const max = formatNumber(day.maxtemp_c);
        const forecastDesc = day.condition?.text || '';
        if (min !== null && max !== null) result += ` | Gün ərzində: ${min}°C - ${max}°C`;
        if (forecastDesc) result += `. ${forecastDesc}`;
        if (Number.isFinite(Number(day.daily_chance_of_rain)) && Number(day.daily_chance_of_rain) > 0) {
            result += ` Yağış ehtimalı ${day.daily_chance_of_rain}%.`;
        }
    }
    if (hours.length > 0) {
        const hourText = hours
            .map((h) => {
                const time = new Date(h.time).toLocaleTimeString('az-AZ', {
                    hour: '2-digit',
                    minute: '2-digit'
                });
                const hTemp = formatNumber(h.temp_c);
                const icon = h.condition?.text || '';
                const rain = Number(h.chance_of_rain) > 0 ? ` 🌧${h.chance_of_rain}%` : '';
                return `${time} ${icon} ${hTemp}°C${rain}`;
            })
            .join('; ');
        result += `\n📅 Növbəti saatlar: ${hourText}`;
    }
    return `${result}. (WeatherAPI.com)`;
}

async function weatherApi(city) {
    if (!WEATHERAPI_API_KEY) return null;
    const url = appendQuery(`${WEATHERAPI_BASE_URL.replace(/\/$/, '')}/forecast.json`, {
        key: WEATHERAPI_API_KEY,
        q: isBaku(city) ? 'Baku,Azerbaijan' : city,
        days: 2,
        aqi: 'no',
        alerts: 'yes',
        lang: 'az'
    });
    const data = await getJson(url, 'WeatherAPI forecast');
    return data ? formatWeatherApi(city, data) : null;
}

async function accuweather(city) {
    if (!ACCUWEATHER_API_KEY) return null;
    const cleanCity = city.trim();
    let locKey =
        locationKeyCache.get(cleanCity.toLowerCase()) || (isBaku(cleanCity) ? BAKU_KEY : null);
    if (!locKey) {
        locKey = await accuweatherSearch(cleanCity);
        if (locKey) locationKeyCache.set(cleanCity.toLowerCase(), locKey);
    }
    if (!locKey) return null;
    const cur = await accuweatherCurrent(locKey);
    if (!cur) {
        logger.warn(`[WEATHER] AccuWeather current conditions unavailable for ${cleanCity}`);
        return null;
    }
    const [forecast, hourly] = await Promise.all([
        accuweatherForecast(locKey),
        accuweatherHourly(locKey)
    ]);
    const desc = cur.WeatherText || '';
    const temp = cur.Temperature?.Metric?.Value;
    const feels = cur.RealFeelTemperature?.Metric?.Value;
    const humidity = cur.RelativeHumidity;
    const wind = cur.Wind?.Speed?.Metric?.Value;
    const windDir = cur.Wind?.Direction?.Localized || '';
    const obsTime = cur.LocalObservationDateTime
        ? new Date(cur.LocalObservationDateTime).toLocaleTimeString('az-AZ', {
            hour: '2-digit',
            minute: '2-digit'
        })
        : '';
    let result = `🌤 ${cleanCity}: ${desc}, ${temp}°C`;
    if (feels !== undefined && feels !== temp) result += ` (hiss ${feels}°C)`;
    if (humidity) result += `, rütubət ${humidity}%`;
    if (wind) result += `, külək ${wind} km/s${windDir ? ' ' + windDir : ''}`;
    if (forecast?.DailyForecasts?.[0]) {
        const day = forecast.DailyForecasts[0];
        const lo = day.Temperature?.Minimum?.Value;
        const hi = day.Temperature?.Maximum?.Value;
        const unit = day.Temperature?.Minimum?.Unit;
        if (lo !== undefined && hi !== undefined) {
            const loC = unit === 'F' ? Math.round(((lo - 32) * 5) / 9) : Math.round(lo);
            const hiC = unit === 'F' ? Math.round(((hi - 32) * 5) / 9) : Math.round(hi);
            result += ` | Gün ərzində: ${loC}°C - ${hiC}°C`;
        }
        const headline = forecast.Headline?.Text;
        if (headline) result += `. ${headline}`;
    }
    if (hourly && hourly.length > 0) {
        const now = new Date();
        const upcoming = hourly.filter((h) => new Date(h.DateTime) > now).slice(0, 6);
        if (upcoming.length > 0) {
            const hours = upcoming
                .map((h) => {
                    const t = new Date(h.DateTime).toLocaleTimeString('az-AZ', {
                        hour: '2-digit',
                        minute: '2-digit'
                    });
                    const hTemp = Math.round(h.Temperature.Value);
                    const icon = h.IconPhrase;
                    const rain = h.PrecipitationProbability > 0 ? ` 🌧${h.PrecipitationProbability}%` : '';
                    return `${t} ${icon} ${hTemp}°C${rain}`;
                })
                .join('; ');
            result += `\n📅 Növbəti saatlar: ${hours}`;
        }
    }
    result += `. (AccuWeather)`;
    if (obsTime) result += ` (${obsTime})`;
    return result;
}

async function getWeather(city) {
    const cleanCity = city.trim();
    const providerAttempts = [
        ['OpenWeather', () => openWeather(cleanCity)],
        ['WeatherAPI.com', () => weatherApi(cleanCity)],
        ['AccuWeather', () => accuweather(cleanCity)]
    ];
    for (const [name, fn] of providerAttempts) {
        try {
            const result = await fn();
            if (result) return result;
        } catch (err) {
            logger.warn(`[WEATHER] ${name} provider failed: ${err.message}`);
        }
    }

    const wttrCity = isBaku(cleanCity) ? 'Baku,Azerbaijan' : cleanCity;
    const url = `https://wttr.in/${encodeURIComponent(wttrCity)}?format=j1`;
    try {
        const res = await new Promise((resolve, reject) => {
            https.get(url, {headers: {'User-Agent': 'curl'}}, resolve).on('error', reject);
        });
        if (res.statusCode !== 200) return null;
        let data = '';
        for await (const chunk of res) data += chunk;
        const json = JSON.parse(data);
        const cur = json.current_condition?.[0];
        if (!cur) return null;
        const temp = cur.temp_C;
        const feels = cur.FeelsLikeC;
        const desc = cur.weatherDesc?.[0]?.value || '';
        const humidity = cur.humidity;
        const wind = cur.windspeedKmph;
        const area = json.nearest_area?.[0];
        const region = area?.region?.[0]?.value || '';
        const country = area?.country?.[0]?.value || '';
        const displayCity = region && country ? `${cleanCity}, ${region}, ${country}` : cleanCity;
        const fallbackNote = ACCUWEATHER_API_KEY
            ? 'fallback; configured weather providers unavailable'
            : 'wttr.in';
        return `🌤 ${displayCity}: ${desc}, ${temp}°C (feels ${feels}°C), humidity ${humidity}%, wind ${wind}km/h. (${fallbackNote})`;
    } catch (err) {
        logger.warn(`[WEATHER] wttr.in failed for ${cleanCity}: ${err.message}`);
        return null;
    }
}

module.exports = {
    getWeather,
    appendApiKey,
    safeUrl,
    shouldRetryWithQueryKey,
    getJsonResponse,
    formatOpenWeather,
    formatWeatherApi
};
