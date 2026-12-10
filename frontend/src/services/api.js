import axios from 'axios';

const baseURL = import.meta.env.VITE_API_BASE_URL || '';

const apiClient = axios.create({
  baseURL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
});

export function extractApiError(error) {
  if (!error.response) {
    return {
      isNetworkError: true,
      status: 0,
      message: 'Backend server is unreachable. Please ensure Express is running on port 5000.',
    };
  }
  return {
    isNetworkError: false,
    status: error.response.status,
    message: error.response.data?.message || `Request failed with status ${error.response.status}`,
    data: error.response.data,
  };
}

export async function fetchHealth() {
  const res = await apiClient.get('/api/health');
  return res.data;
}

export async function fetchProducts() {
  const res = await apiClient.get('/api/products');
  return res.data.products;
}

export async function fetchConfig() {
  const res = await apiClient.get('/api/config');
  return res.data.config;
}

export async function updateConfig(payload) {
  const res = await apiClient.put('/api/config', payload);
  return res.data;
}

/**
 * Sends a real purchase request through the active or selected rate limiter.
 * HTTP 429 is returned as a structured rate-limit decision rather than throwing an unhandled exception.
 */
export async function sendPurchaseRequest({ clientId, productId, algorithm }) {
  try {
    const res = await apiClient.post('/api/purchase', { clientId, productId, algorithm });
    return res.data;
  } catch (error) {
    if (error.response && error.response.status === 429) {
      return error.response.data;
    }
    throw error;
  }
}

export async function runSimulation(payload) {
  const res = await apiClient.post('/api/simulate', payload);
  return res.data;
}

export async function fetchDashboard() {
  const res = await apiClient.get('/api/dashboard');
  return res.data;
}

export async function fetchSlidingWindowState(clientId) {
  const params = clientId ? { clientId } : {};
  const res = await apiClient.get('/api/sliding-window-state', { params });
  return res.data;
}

export async function fetchLogs(filters = {}) {
  const res = await apiClient.get('/api/logs', { params: filters });
  return res.data;
}

export async function fetchBenchmarks() {
  const res = await apiClient.get('/api/benchmarks');
  return res.data;
}

export async function resetBackendState() {
  const res = await apiClient.post('/api/reset');
  return res.data;
}
