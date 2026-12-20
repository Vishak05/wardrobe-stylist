import * as ImagePicker from 'expo-image-picker';
import api from './api';

// Returns the chosen image asset, or null if the user cancelled.
export async function chooseImage(source) {
  const options = { mediaTypes: ['images'], quality: 0.8 };
  const result = source === 'camera'
    ? await ImagePicker.launchCameraAsync(options)
    : await ImagePicker.launchImageLibraryAsync(options);
  return result.canceled ? null : result.assets[0];
}

export function buildImageFormData(asset, userId) {
  const { uri } = asset;
  const filename = uri.split('/').pop();
  const match = filename.match(/\.(\w+)$/);
  const guessedType = match ? `image/${match[1].toLowerCase()}` : 'image/jpeg';
  // "image/jpg" isn't a registered MIME type, and the backend rejects it with a 415.
  const type = (asset.mimeType || guessedType).replace('image/jpg', 'image/jpeg');

  const formData = new FormData();
  formData.append('user_id', userId);
  formData.append('image', { uri, name: filename, type });
  return formData;
}

// Polls until the worker finishes. Returns the final item, or null on timeout.
// 80 polls x 3s = 240s, enough for the worker's Gemini retries (15s + 30s + 60s of waiting).
export async function pollItem(itemId, { onUpdate, onError } = {}, maxAttempts = 80) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    try {
      const { data } = await api.get(`/wardrobe/${itemId}`);
      onUpdate?.(data);
      if (data.status === 'completed' || data.status === 'failed') {
        return data;
      }
    } catch (error) {
      onError?.(error);
    }
  }
  return null;
}

// FastAPI sends a string detail for most errors, and a list of problems for validation errors.
export function errorMessage(error, fallback) {
  const detail = error.response?.data?.detail;
  if (Array.isArray(detail)) {
    return detail.map((problem) => problem.msg).join('\n');
  }
  return detail || fallback;
}
