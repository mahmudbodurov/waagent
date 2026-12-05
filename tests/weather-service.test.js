const assert = require('assert');
const fs = require('fs');

process.env.ACCUWEATHER_API_KEY = 'test-secret-key';
process.env.OPENWEATHER_API_KEY = 'openweather-secret';
process.env.WEATHERAPI_API_KEY = 'weatherapi-secret';
process.env.OPENWEATHER_DAILY_LIMIT = '2';
process.env.HISTORY_DB_PATH = `/private/tmp/wpbot-weather-service-${process.pid}.db`;

for (const suffix of ['', '-shm', '-wal']) {
  try {
    fs.unlinkSync(`${process.env.HISTORY_DB_PATH}${suffix}`);
  } catch {}
}

const {
  canUseWeatherProvider,
  getWeatherProviderUsage,
  initHistoryDb,
  recordWeatherProviderUsage,
  releaseWeatherProviderUsage,
  reserveWeatherProviderUsage,
  weatherUsageDateKey
} = require('../src/history');

const {
  appendApiKey,
  formatOpenWeather,
  formatWeatherApi,
  safeUrl,
  shouldRetryWithQueryKey
} = require('../src/services/weather');

initHistoryDb();

const url = appendApiKey(
  'https://dataservice.accuweather.com/currentconditions/v1/27103?language=az&details=true'
);

assert.ok(url.includes('apikey=test-secret-key'));
assert.ok(url.includes('language=az'));
assert.ok(url.includes('details=true'));
assert.ok(!safeUrl(url).includes('test-secret-key'));
assert.ok(safeUrl(url).includes('apikey=%5Bredacted%5D'));
assert.ok(
  !safeUrl('https://api.openweathermap.org/data/3.0/onecall?appid=openweather-secret').includes(
    'openweather-secret'
  )
);
assert.ok(
  !safeUrl('https://api.weatherapi.com/v1/forecast.json?key=weatherapi-secret').includes(
    'weatherapi-secret'
  )
);

assert.strictEqual(shouldRetryWithQueryKey(400), true);
assert.strictEqual(shouldRetryWithQueryKey(401), true);
assert.strictEqual(shouldRetryWithQueryKey(403), true);
assert.strictEqual(shouldRetryWithQueryKey(429), false);
assert.strictEqual(shouldRetryWithQueryKey(500), false);

const dateKey = weatherUsageDateKey(new Date('2026-05-20T12:00:00+04:00'));
assert.strictEqual(canUseWeatherProvider('openweather_onecall', 2, dateKey), true);
assert.deepStrictEqual(getWeatherProviderUsage('openweather_onecall', dateKey), {
  date: dateKey,
  count: 0
});
assert.deepStrictEqual(reserveWeatherProviderUsage('openweather_onecall', 2, dateKey), {
  date: dateKey,
  count: 1,
  allowed: true,
  limit: 2
});
recordWeatherProviderUsage('openweather_onecall', dateKey);
assert.strictEqual(canUseWeatherProvider('openweather_onecall', 2, dateKey), false);
assert.strictEqual(getWeatherProviderUsage('openweather_onecall', dateKey).count, 2);
assert.deepStrictEqual(reserveWeatherProviderUsage('openweather_onecall', 2, dateKey), {
  date: dateKey,
  count: 2,
  allowed: false,
  limit: 2
});
assert.strictEqual(releaseWeatherProviderUsage('openweather_onecall', dateKey).count, 1);
assert.strictEqual(canUseWeatherProvider('openweather_onecall', 2, dateKey), true);

const openWeatherText = formatOpenWeather(
  'Baku',
  { name: 'Baku', country: 'AZ' },
  {
    timezone: 'Asia/Baku',
    current: {
      dt: 1779235200,
      temp: 21.4,
      feels_like: 21.1,
      humidity: 60,
      wind_speed: 4,
      weather: [{ description: 'az buludlu' }]
    },
    daily: [{ temp: { min: 18, max: 24 }, summary: 'Günün xülasəsi' }],
    hourly: [{ dt: 1779238800, temp: 22, pop: 0.2, weather: [{ description: 'yağış' }] }]
  }
);
assert.match(openWeatherText, /OpenWeather/);
assert.match(openWeatherText, /Gün ərzində: 18°C - 24°C/);
assert.match(openWeatherText, /🌧20%/);

const weatherApiText = formatWeatherApi('Baku', {
  location: { name: 'Baku', country: 'Azerbaijan' },
  current: {
    temp_c: 20,
    feelslike_c: 19,
    humidity: 70,
    wind_kph: 12,
    condition: { text: 'Partly cloudy' }
  },
  forecast: {
    forecastday: [
      {
        day: {
          mintemp_c: 17,
          maxtemp_c: 23,
          daily_chance_of_rain: 30,
          condition: { text: 'Patchy rain' }
        },
        hour: []
      }
    ]
  }
});
assert.match(weatherApiText, /WeatherAPI\.com/);
assert.match(weatherApiText, /Yağış ehtimalı 30%/);

console.log('weather service tests passed');
