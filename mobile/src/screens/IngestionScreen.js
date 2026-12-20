import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Button, Image, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import api from '../api';
import { apiBaseUrl, resolveMediaUrl } from '../api';
import ItemDetailModal from '../components/ItemDetailModal';
import { buildImageFormData, chooseImage, errorMessage, pollItem } from '../itemUploads';

export default function IngestionScreen({ userId }) {
  const [selectedImage, setSelectedImage] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('Select or capture a photo to begin ingestion.');
  const [itemData, setItemData] = useState(null);
  const [tagging, setTagging] = useState(false);

  const finishManualTagging = async (changed) => {
    setTagging(false);
    if (!changed) {
      return;
    }
    try {
      const { data } = await api.get(`/wardrobe/${itemData.item_id}`);
      setItemData(data);
      setStatusMessage(data.status === 'completed' ? 'Tagged by hand and added to your closet.' : `Current status: ${data.status}`);
    } catch (error) {
      if (error.response?.status === 404) {
        // The item was deleted from the editor.
        setItemData(null);
        setStatusMessage('Item deleted.');
      } else {
        setStatusMessage('Could not reload the item. Check the Closet to see your changes.');
      }
    }
  };

  useEffect(() => {
    requestPermissions();
  }, []);

  const requestPermissions = async () => {
    const mediaResult = await ImagePicker.requestMediaLibraryPermissionsAsync();
    const cameraResult = await ImagePicker.requestCameraPermissionsAsync();

    if (!mediaResult.granted || !cameraResult.granted) {
      Alert.alert('Permissions required', 'Camera and media library permissions are required for wardrobe ingestion.');
    }
  };

  const selectImage = async (source) => {
    const asset = await chooseImage(source);
    if (asset) {
      setSelectedImage(asset);
      setStatusMessage(source === 'camera' ? 'Photo captured. Ready to upload.' : 'Image selected. Ready to upload.');
      setItemData(null);
    }
  };

  const uploadImage = async () => {
    if (!selectedImage) {
      Alert.alert('No image selected', 'Please select or capture an image first.');
      return;
    }
    setUploading(true);
    setStatusMessage('Uploading image...');

    try {
      const response = await api.post('/wardrobe/ingest', buildImageFormData(selectedImage, userId), {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setStatusMessage('Ingestion request accepted. Polling status...');
      await pollItemStatus(response.data.item_id);
    } catch (error) {
      console.error(error);
      Alert.alert('Upload failed', errorMessage(error, 'Unable to send image to the wardrobe backend.'));
      setStatusMessage('Upload failed. Check network and API configuration.');
    } finally {
      setUploading(false);
    }
  };

  const pollItemStatus = async (id) => {
    const item = await pollItem(id, {
      onUpdate: (data) => {
        setItemData(data);
        setStatusMessage(`Current status: ${data.status}`);
      },
      onError: (error) => {
        console.error(error);
        setStatusMessage('Polling failed. Will retry...');
      },
    });
    if (!item) {
      setStatusMessage('Polling timed out. Please check the backend and try again.');
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Wardrobe Ingestion</Text>
        <Text style={styles.subtitle}>API Host: {apiBaseUrl}</Text>
        <View style={styles.buttonGroup}>
          <Button title="Pick from Library" onPress={() => selectImage('library')} />
          <View style={styles.buttonSpacer} />
          <Button title="Take Photo" onPress={() => selectImage('camera')} />
        </View>

        {selectedImage ? (
          <Image source={{ uri: selectedImage.uri }} style={styles.preview} />
        ) : (
          <View style={styles.placeholder}>
            <Text style={styles.placeholderText}>No image selected</Text>
          </View>
        )}

        <Button title="Upload & Process" onPress={uploadImage} disabled={uploading || !selectedImage} />
        {uploading && <ActivityIndicator style={styles.spinner} />}

        <View style={styles.statusBox}>
          <Text style={styles.statusLabel}>Status</Text>
          <Text style={styles.statusText}>{statusMessage}</Text>
        </View>

        {itemData && (itemData.processed_image_url || itemData.status === 'failed') ? (
          <View style={styles.resultBox}>
            <Text style={styles.resultTitle}>Ingested Item</Text>
            <Image source={{ uri: resolveMediaUrl(itemData.processed_image_url || itemData.raw_image_url) }} style={styles.resultImage} />
            <Text style={styles.resultText}>Category: {itemData.category || 'N/A'}</Text>
            <Text style={styles.resultText}>Primary color: {itemData.primary_color || 'N/A'}</Text>
            <Text style={styles.resultText}>Status: {itemData.status}</Text>
            {itemData.status === 'failed' ? (
              <>
                <Text style={styles.resultText}>Auto-tagging failed. You can add the details yourself.</Text>
                <Button title="Tag manually" onPress={() => setTagging(true)} />
              </>
            ) : null}
          </View>
        ) : null}
        {tagging && itemData ? (
          <ItemDetailModal item={itemData} userId={userId} onClose={finishManualTagging} />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
  },
  content: {
    padding: 20,
  },
  title: {
    fontSize: 28,
    marginBottom: 12,
    fontWeight: '700',
  },
  subtitle: {
    marginBottom: 18,
    color: '#555',
  },
  buttonGroup: {
    flexDirection: 'row',
    marginBottom: 18,
  },
  buttonSpacer: {
    width: 14,
  },
  preview: {
    width: '100%',
    height: 320,
    borderRadius: 12,
    marginBottom: 18,
  },
  placeholder: {
    width: '100%',
    height: 320,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#ddd',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  placeholderText: {
    color: '#888',
  },
  statusBox: {
    marginTop: 18,
    padding: 16,
    backgroundColor: '#f8f8ff',
    borderRadius: 10,
  },
  statusLabel: {
    fontWeight: '700',
    marginBottom: 8,
  },
  statusText: {
    color: '#333',
  },
  resultBox: {
    marginTop: 22,
    padding: 16,
    backgroundColor: '#f1fdf5',
    borderRadius: 10,
  },
  resultTitle: {
    fontWeight: '700',
    marginBottom: 10,
  },
  resultImage: {
    width: '100%',
    height: 240,
    borderRadius: 12,
    marginBottom: 12,
  },
  resultText: {
    marginBottom: 6,
  },
  spinner: {
    marginVertical: 16,
  },
});
