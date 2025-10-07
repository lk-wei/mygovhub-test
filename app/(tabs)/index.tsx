import * as ImagePicker from 'expo-image-picker';
import React, { useState } from 'react';
import { ActivityIndicator, Image, SafeAreaView, StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { getPresignedUrl, requestFaceComparison, uploadToS3 } from '../../api/face_rekon';

/**
 * NOTE: This is a conceptual React Native component. For a real app:
 * 1.  You would use a library like `expo-camera` or `react-native-vision-camera` to access the device's camera.
 * 2.  AWS credentials should NEVER be stored in the app. The comparison logic should be on a secure backend (e.g., AWS Lambda).
 * The app would upload the images to the backend, which then calls AWS Rekognition.
 */

// Types for props
type ImageDisplayProps = {
  title: string;
  source: string | null;
  onCapture: () => void;
};

// A component to display the image or a placeholder
const ImageDisplay: React.FC<ImageDisplayProps> = ({ title, source, onCapture }) => (
  <View style={styles.imageDisplayContainer}>
    <Text style={styles.imageTitle}>{title}</Text>
    <View style={styles.imagePreview}>
      {source ? (
        <Image source={{ uri: source }} style={styles.image} />
      ) : (
        <Text style={styles.imagePlaceholderText}>Image Preview</Text>
      )}
    </View>
    <TouchableOpacity style={styles.actionButton} onPress={onCapture}>
      <Text style={styles.actionButtonText}>
        {source ? 'Retake Photo' : `Capture ${title}`}
      </Text>
    </TouchableOpacity>
  </View>
);

// A component to display the verification result
type ResultDisplayProps = {
  similarity: number | null;
  error: string;
  loading: boolean;
};

const ResultDisplay: React.FC<ResultDisplayProps> = ({ similarity, error, loading }) => {
  if (loading) {
    return (
      <View style={styles.resultContainer}>
        <ActivityIndicator size="large" color="#007AFF" />
        <Text style={styles.loadingText}>Comparing faces...</Text>
      </View>
    );
  }

  if (error) {
    return (
        <View style={[styles.resultContainer, styles.errorBg]}>
            <Text style={styles.errorText}>{error}</Text>
        </View>
    );
  }

  if (similarity === null) {
    return (
      <View style={styles.resultContainer}>
        <Text style={styles.placeholderResultText}>Results will be shown here.</Text>
      </View>
    );
  }

  const isMatch = similarity >= 80;
  const resultColor = isMatch ? '#28a745' : '#fd7e14';
  const resultBg = isMatch ? 'rgba(40, 167, 69, 0.1)' : 'rgba(253, 126, 20, 0.1)';
  const resultText = isMatch ? 'Faces Match' : 'Faces Do Not Match';

  return (
    <View style={[styles.resultContainer, { backgroundColor: resultBg }]}>
      <Text style={[styles.similarityScore, { color: resultColor }]}>{similarity.toFixed(2)}%</Text>
      <Text style={[styles.similarityText, { color: resultColor }]}>{resultText}</Text>
      <Text style={styles.similaritySubText}>(Similarity Score)</Text>
    </View>
  );
};


// --- Main App Screen ---
export default function IdVerifierScreen() {
  const [idPhoto, setIdPhoto] = useState<string | null>(null);
  const [selfie, setSelfie] = useState<string | null>(null);
  const [similarity, setSimilarity] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  // Camera modal state for immediate-capture flow
  const [isCameraVisible, setIsCameraVisible] = useState<boolean>(false);
  const [cameraMode, setCameraMode] = useState<'id' | 'selfie'>('id');
  const [isSequence, setIsSequence] = useState<boolean>(false);
  const cameraRef = React.useRef<any>(null);

  const handleCapturePhoto = async (type: 'id' | 'selfie') => {
    try {
      // Request camera permissions
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (permission.status !== 'granted') {
        setError('Camera permission is required to take photos.');
        return;
      }

      // Launch device camera
      const result: any = await ImagePicker.launchCameraAsync({
        allowsEditing: true,
        aspect: type === 'id' ? [4, 3] : [1, 1],
        quality: 0.8,
      });

      // Handle result format (newer SDKs return assets array)
      let uri: string | null = null;
      if (result && result.assets && result.assets.length > 0) {
        uri = result.assets[0].uri;
      } else if (result && result.uri) {
        uri = result.uri;
      }

      if (!uri) {
        // user cancelled
        return;
      }

      if (type === 'id') setIdPhoto(uri);
      else setSelfie(uri);

      setSimilarity(null);
      setError('');
    } catch (err) {
      console.error('Camera error', err);
      setError('Failed to open camera.');
    }
  };

  // New: capture ID with back camera then automatically open front camera for selfie
  const captureIdThenSelfie = async () => {
    // Open camera modal in ID mode and mark sequence
    setCameraMode('id');
    setIsSequence(true);
    setIsCameraVisible(true);
  };

  // Capture only selfie with front camera (used for retake)
  const captureSelfieOnly = async () => {
    // Open camera modal in selfie mode (not sequence)
    setCameraMode('selfie');
    setIsSequence(false);
    setIsCameraVisible(true);
  };

  // Handle taking a picture from the Camera modal (no confirm/preview)
  const handleTakeFromCamera = async () => {
    try {
      if (!cameraRef.current) return;
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.8, skipProcessing: true });
      const uri = photo?.uri ?? null;
      if (!uri) return;

      if (cameraMode === 'id') {
        setIdPhoto(uri);
        setSimilarity(null);
      } else {
        setSelfie(uri);
      }

      if (isSequence && cameraMode === 'id') {
        // switch to selfie capture and keep modal open
        setCameraMode('selfie');
        // small delay to allow camera switch
        await new Promise((r) => setTimeout(r, 250));
        return;
      }

      // close modal after single capture (or after selfie in sequence)
      setIsCameraVisible(false);
      setIsSequence(false);
      setError('');
    } catch (err) {
      console.error('Camera take error', err);
      setError('Failed to take picture.');
      setIsCameraVisible(false);
      setIsSequence(false);
    }
  };

  const handleCompareFaces = async () => {
    if (!idPhoto || !selfie) {
      setError('Please capture both ID and selfie first.');
      return;
    }

    setLoading(true);
    setError('');
    setSimilarity(null);

    try {
      // Helper to fetch the image and determine type
      const fetchType = async (uri: string) => {
        const res = await fetch(uri);
        const blob = await res.blob();
        return blob.type || 'image/jpeg';
      };

      // Prepare ID photo upload
      const idFileType = await fetchType(idPhoto);
      const idFileName = `id-${Date.now()}.jpg`;
      const idPresigned = await getPresignedUrl(idFileName, idFileType);
      const idUploadUrl = idPresigned.presignedUrl || idPresigned.uploadUrl || idPresigned.url;
      const idKey = idPresigned.key || idPresigned.keyName || idPresigned.objectKey;
      if (!idUploadUrl || !idKey) throw new Error('Invalid upload URL for ID photo');
      await uploadToS3(idUploadUrl, idPhoto, idFileType);

      // Prepare selfie upload
      const selfieFileType = await fetchType(selfie);
      const selfieFileName = `selfie-${Date.now()}.jpg`;
      const selfiePresigned = await getPresignedUrl(selfieFileName, selfieFileType);
      const selfieUploadUrl = selfiePresigned.presignedUrl || selfiePresigned.uploadUrl || selfiePresigned.url;
      const selfieKey = selfiePresigned.key || selfiePresigned.keyName || selfiePresigned.objectKey;
      if (!selfieUploadUrl || !selfieKey) throw new Error('Invalid upload URL for selfie');
      await uploadToS3(selfieUploadUrl, selfie, selfieFileType);

      // Request face comparison from backend
      const comparison = await requestFaceComparison(idKey, selfieKey);
      if (comparison && typeof comparison.similarity === 'number') {
        setSimilarity(comparison.similarity);
      } else if (comparison && typeof comparison.similarity === 'string') {
        setSimilarity(Number(comparison.similarity));
      } else {
        throw new Error('Unexpected response from face comparison API');
      }
    } catch (err: any) {
      console.error('Face comparison error', err);
      setError(err.message || 'Face comparison failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar barStyle="dark-content" />
      <View style={styles.container}>
        <View style={styles.header}>
            <Text style={styles.headerTitle}>ID Verification</Text>
            <Text style={styles.headerSubtitle}>Capture an ID and a selfie to compare faces.</Text>
        </View>

        <View style={styles.card}>
            <ImageDisplay
              title="ID Photo"
              source={idPhoto}
              onCapture={() => handleCapturePhoto('id')}
            />
            <ImageDisplay
              title="Selfie"
              source={selfie}
              onCapture={() => handleCapturePhoto('selfie')}
            />
        </View>

        <View style={styles.card}>
            <TouchableOpacity
                style={[styles.actionButton, styles.compareButton, (!idPhoto || !selfie || loading) && styles.disabledButton]}
                onPress={handleCompareFaces}
                disabled={!idPhoto || !selfie || loading}
            >
              <Text style={styles.actionButtonText}>{loading ? 'Analyzing...' : 'Compare Faces'}</Text>
            </TouchableOpacity>
            <ResultDisplay similarity={similarity} error={error} loading={loading} />
        </View>
      </View>
    </SafeAreaView>
  );
}

// --- Styles ---
const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#f0f2f5',
  },
  container: {
    flex: 1,
    padding: 16,
  },
  header: {
    alignItems: 'center',
    marginBottom: 24,
  },
  headerTitle: {
    fontSize: 32,
    fontWeight: 'bold',
    color: '#1c1c1e',
  },
  headerSubtitle: {
    fontSize: 16,
    color: '#6c6c6e',
    marginTop: 4,
    textAlign: 'center'
  },
  card: {
    backgroundColor: 'white',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
  },
  imageDisplayContainer: {
    alignItems: 'center',
    marginVertical: 10,
  },
  imageTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: '#3c3c3e',
    marginBottom: 12,
  },
  imagePreview: {
    width: '100%',
    height: 150,
    backgroundColor: '#e2e8f0',
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#cbd5e1',
    borderStyle: 'dashed',
    marginBottom: 12,
  },
  image: {
    width: '100%',
    height: '100%',
    borderRadius: 6,
  },
  imagePlaceholderText: {
    color: '#64748b',
  },
  actionButton: {
    backgroundColor: '#007AFF',
    paddingVertical: 12,
    paddingHorizontal: 24,
    borderRadius: 8,
    width: '100%',
    alignItems: 'center',
  },
  actionButtonText: {
    color: 'white',
    fontSize: 16,
    fontWeight: 'bold',
  },
  compareButton: {
    backgroundColor: '#34C759',
  },
  disabledButton: {
    backgroundColor: '#a9a9a9',
  },
  resultContainer: {
    marginTop: 16,
    padding: 16,
    borderRadius: 8,
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 8,
    fontSize: 16,
    color: '#007AFF',
  },
  placeholderResultText: {
    fontSize: 16,
    color: '#6c6c6e',
  },
  similarityScore: {
    fontSize: 36,
    fontWeight: 'bold',
  },
  similarityText: {
    fontSize: 18,
    fontWeight: '600',
  },
  similaritySubText: {
    fontSize: 14,
    color: '#6c6c6e',
    marginTop: 4,
  },
  errorBg: {
    backgroundColor: 'rgba(255, 59, 48, 0.1)',
  },
  errorText: {
    color: '#ff3b30',
    fontWeight: '600',
  }
});
