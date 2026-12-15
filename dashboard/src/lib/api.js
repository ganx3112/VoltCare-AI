const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000').replace(/\/+$/, '');

async function request(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || `Request failed (${response.status})`);
  }
  return data;
}

export function fetchDashboardOverview() {
  return request('/api/dashboard/overview');
}

export function fetchWhatsAppChat(phone, options = {}) {
  return request(`/api/dashboard/chat/${encodeURIComponent(phone)}`, options);
}

export function resolveEscalation(id, assignedAdvisor = 'Senior EV Advisor') {
  return request(`/api/dashboard/escalations/${encodeURIComponent(id)}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ assigned_advisor: assignedAdvisor }),
  });
}

export function runNextFollowup(ticketId) {
  return request(`/api/dashboard/tickets/${encodeURIComponent(ticketId)}/run-followup`, {
    method: 'POST',
  });
}
