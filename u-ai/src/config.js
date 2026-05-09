export const uAiApiBase = import.meta.env.VITE_U_AI_API_BASE || "";
export const uAiModel = import.meta.env.VITE_U_AI_MODEL || "u-ai-ragflow";
export const uAiGatewayBaseUrl = import.meta.env.VITE_U_AI_GATEWAY_BASE_URL || "http://localhost:7080/api/v1";
export const uAiRagflowApiBaseUrl = import.meta.env.VITE_U_AI_RAGFLOW_API_BASE_URL || "http://localhost:7080/ragflow/api/v1";
export const uAiRagflowChatId = import.meta.env.VITE_U_AI_RAGFLOW_CHAT_ID || "replace-with-ragflow-chat-id";
export const uAiRagflowDatasetId = import.meta.env.VITE_U_AI_RAGFLOW_DATASET_ID || "";

export const productConfig = {
  name: "U-AI",
  defaultUser: "user",
};
