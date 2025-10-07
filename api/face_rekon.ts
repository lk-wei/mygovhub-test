// ✅ Base API URL (stage + resource, NOT including specific endpoint)
const API_GATEWAY_URL = 'https://bgtwfazuu1.execute-api.us-east-1.amazonaws.com/default/FaceRekon';

/**
 * Get pre-signed S3 upload URL
 */
export const getPresignedUrl = async (fileName: string, fileType: string) => {
  try {
    const url = `${API_GATEWAY_URL}/request-upload-url`; // ✅ Correct
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName, fileType }),
    });

    if (!response.ok) {
      const bodyText = await response.text();
      console.error(`getPresignedUrl failed. url=${url} status=${response.status} body=${bodyText}`);
      throw new Error(`Failed to get upload URL (status ${response.status}). Response: ${bodyText}`);
    }

    return await response.json();
  } catch (error) {
    console.error('Error getting pre-signed URL:', error);
    throw error;
  }
};

/**
 * Upload to S3
 */
export const uploadToS3 = async (presignedUrl: string, imageUri: string, fileType: string) => {
  const response = await fetch(imageUri);
  const blob = await response.blob();
  const uploadResponse = await fetch(presignedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': fileType },
    body: blob,
  });
  if (!uploadResponse.ok) {
    const text = await uploadResponse.text();
    throw new Error(`S3 upload failed (${uploadResponse.status}). ${text}`);
  }
};

/**
 * Compare faces
 */
export const requestFaceComparison = async (idKey: string, selfieKey: string) => {
  try {
    const url = `${API_GATEWAY_URL}/compare-faces`; // ✅ Correct
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceImageKey: idKey,
        targetImageKey: selfieKey,
      }),
    });

    if (!response.ok) {
      const bodyText = await response.text();
      console.error(`requestFaceComparison failed. url=${url} status=${response.status} body=${bodyText}`);
      throw new Error(`Face comparison failed (status ${response.status}). Response: ${bodyText}`);
    }

    return await response.json();
  } catch (error) {
    console.error('Error requesting face comparison:', error);
    throw error;
  }
};
