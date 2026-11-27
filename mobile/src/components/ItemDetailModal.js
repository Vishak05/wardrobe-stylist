import { useState } from 'react';
import { ActivityIndicator, Alert, Button, Image, Modal, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import api, { resolveMediaUrl } from '../api';
import { buildImageFormData, chooseImage, errorMessage, pollItem } from '../itemUploads';

const CATEGORIES = ['top', 'bottom', 'outerwear', 'dress', 'footwear', 'accessory'];
const TEXT_FIELDS = [
  { key: 'sub_category', label: 'Type', required: true },
  { key: 'primary_color', label: 'Primary colour', required: true },
  { key: 'secondary_color', label: 'Secondary colour' },
  { key: 'pattern', label: 'Pattern' },
  { key: 'fit', label: 'Fit' },
  { key: 'material', label: 'Material' },
];

const formFromItem = (item) => ({
  category: item.category,
  ...Object.fromEntries(TEXT_FIELDS.map(({ key }) => [key, item[key] || ''])),
  season_tags: (item.season_tags || []).join(', '),
});

// Full-screen editor for one closet item. onClose(changed) tells the Closet whether to reload.
export default function ItemDetailModal({ item: initialItem, userId, onClose }) {
  const [item, setItem] = useState(initialItem);
  const [form, setForm] = useState(() => formFromItem(initialItem));
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [changed, setChanged] = useState(false);

  // The backend rejects edits while the worker is re-tagging, so the form locks until it finishes.
  const processing = item.status === 'pending' || item.status === 'processing';
  // Saving the required details on a failed item adds it to the closet.
  const needsTagging = item.status === 'failed';
  const locked = busy || processing;
  const params = { user_id: userId };
  const setField = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const close = () => onClose(changed);

  const save = async () => {
    if (!form.category || TEXT_FIELDS.some(({ key, required }) => required && !form[key].trim())) {
      Alert.alert('Missing details', 'Category, type and primary colour are required.');
      return;
    }
    const payload = {
      category: form.category,
      ...Object.fromEntries(TEXT_FIELDS.map(({ key }) => [key, form[key].trim() || null])),
      season_tags: form.season_tags.split(',').map((tag) => tag.trim()).filter(Boolean),
    };
    setBusy(true);
    setStatusMessage('Saving...');
    try {
      const { data } = await api.patch(`/wardrobe/${item.item_id}`, payload, { params });
      setStatusMessage(needsTagging && data.status === 'completed' ? 'Tagged and added to your closet.' : 'Saved.');
      setItem(data);
      setForm(formFromItem(data));
      setChanged(true);
    } catch (error) {
      setStatusMessage('');
      Alert.alert('Save failed', errorMessage(error, 'Could not save your changes.'));
    } finally {
      setBusy(false);
    }
  };

  const uploadNewPhoto = async (source) => {
    const asset = await chooseImage(source);
    if (!asset) {
      return;
    }
    setBusy(true);
    setStatusMessage('Uploading the new photo...');
    try {
      await api.post(`/wardrobe/${item.item_id}/image`, buildImageFormData(asset, userId), {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setChanged(true);
      setItem((current) => ({ ...current, status: 'pending' }));
      setStatusMessage('Re-tagging the new photo...');
      const final = await pollItem(item.item_id, { onUpdate: setItem });
      if (!final) {
        setStatusMessage('Still processing. Refresh the Closet in a few minutes.');
      } else if (final.status === 'failed') {
        setStatusMessage(`Re-tagging failed: ${final.failure_reason || 'unknown error'}. Try retaking the photo.`);
      } else {
        setForm(formFromItem(final));
        setStatusMessage('Photo updated and re-tagged.');
      }
    } catch (error) {
      setStatusMessage('');
      Alert.alert('Upload failed', errorMessage(error, 'Could not upload the new photo.'));
    } finally {
      setBusy(false);
    }
  };

  const retake = () => {
    Alert.alert('Retake photo', 'The new photo will be re-tagged, replacing the current details.', [
      { text: 'Take photo', onPress: () => uploadNewPhoto('camera') },
      { text: 'Choose from library', onPress: () => uploadNewPhoto('library') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const deleteItem = async () => {
    setBusy(true);
    try {
      await api.delete(`/wardrobe/${item.item_id}`, { params });
      onClose(true);
    } catch (error) {
      setBusy(false);
      Alert.alert('Delete failed', errorMessage(error, 'Could not delete the item.'));
    }
  };

  const confirmDelete = () => {
    Alert.alert('Delete item?', 'This permanently removes the item and its photos.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: deleteItem },
    ]);
  };

  const imageUri = resolveMediaUrl(item.processed_image_url || item.raw_image_url);

  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.container}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.header}>
            <Text style={styles.title}>{needsTagging ? 'Tag item' : 'Edit item'}</Text>
            <Button title="Close" onPress={close} />
          </View>

          {imageUri ? (
            <Image source={{ uri: imageUri }} style={styles.image} resizeMode="contain" />
          ) : (
            <View style={[styles.image, styles.placeholder]}>
              <Text style={styles.placeholderText}>No image yet</Text>
            </View>
          )}
          {needsTagging ? (
            <View style={styles.banner}>
              <Text style={styles.bannerTitle}>Auto-tagging failed</Text>
              {item.failure_reason ? (
                <Text style={styles.bannerReason} numberOfLines={2}>{item.failure_reason}</Text>
              ) : null}
              <Text style={styles.bannerText}>
                Fill in the details below and save to add it to your closet, or retake the photo to try auto-tagging again.
              </Text>
            </View>
          ) : null}
          {statusMessage ? <Text style={styles.status}>{statusMessage}</Text> : null}
          {busy ? <ActivityIndicator style={styles.spinner} /> : null}

          <Text style={styles.label}>Category *</Text>
          <View style={styles.chips}>
            {CATEGORIES.map((category) => {
              const selected = form.category === category;
              return (
                <Pressable
                  key={category}
                  onPress={() => setField('category', category)}
                  disabled={locked}
                  style={[styles.chip, selected && styles.chipSelected]}
                >
                  <Text style={selected ? styles.chipTextSelected : styles.chipText}>{category}</Text>
                </Pressable>
              );
            })}
          </View>

          {TEXT_FIELDS.map(({ key, label, required }) => (
            <View key={key}>
              <Text style={styles.label}>{label}{required ? ' *' : ''}</Text>
              <TextInput
                style={styles.input}
                value={form[key]}
                onChangeText={(value) => setField(key, value)}
                editable={!locked}
                autoCapitalize="none"
              />
            </View>
          ))}

          <Text style={styles.label}>Season / weather tags</Text>
          <TextInput
            style={styles.input}
            value={form.season_tags}
            onChangeText={(value) => setField('season_tags', value)}
            editable={!locked}
            autoCapitalize="none"
            placeholder="Comma-separated, e.g. summer, warm"
          />

          <View style={styles.actions}>
            <Button title={needsTagging ? 'Save and add to closet' : 'Save changes'} onPress={save} disabled={locked} />
            <Button title="Retake photo" onPress={retake} disabled={locked} />
            <Button title="Delete item" color="#c62828" onPress={confirmDelete} disabled={busy} />
          </View>
        </ScrollView>
      </SafeAreaView>
    </Modal>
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
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
  },
  image: {
    width: '100%',
    height: 260,
    borderRadius: 12,
    backgroundColor: '#f4f4f5',
    marginBottom: 12,
  },
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  placeholderText: {
    color: '#888',
  },
  status: {
    color: '#333',
    marginBottom: 8,
  },
  banner: {
    backgroundColor: '#fff4e5',
    borderColor: '#f0b35b',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  bannerTitle: {
    fontWeight: '700',
    color: '#8a4b00',
    marginBottom: 4,
  },
  bannerReason: {
    color: '#8a4b00',
    fontSize: 12,
    marginBottom: 6,
  },
  bannerText: {
    color: '#5c3a00',
  },
  spinner: {
    marginVertical: 8,
  },
  label: {
    fontWeight: '600',
    marginTop: 12,
    marginBottom: 6,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#ccc',
  },
  chipSelected: {
    backgroundColor: '#1d4ed8',
    borderColor: '#1d4ed8',
  },
  chipText: {
    color: '#333',
  },
  chipTextSelected: {
    color: '#fff',
  },
  input: {
    height: 44,
    borderColor: '#ccc',
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
  },
  actions: {
    marginTop: 24,
    gap: 12,
  },
});
