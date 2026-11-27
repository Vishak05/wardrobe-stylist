import { useEffect, useState } from 'react';
import { ActivityIndicator, Button, FlatList, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import api, { resolveMediaUrl } from '../api';
import ItemDetailModal from '../components/ItemDetailModal';
import WardrobeCard from '../components/WardrobeCard';

export default function DigitalClosetScreen({ userId }) {
  const navigation = useNavigation();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState('Enter a user ID and fetch completed wardrobe items.');
  const [selectedItem, setSelectedItem] = useState(null);

  useEffect(() => {
    fetchItems();
  }, []);

  const fetchItems = async () => {
    if (!userId) {
      setStatusMessage('User ID is required.');
      return;
    }
    setLoading(true);
    setStatusMessage('Loading completed items...');
    try {
      const response = await api.get('/wardrobe/completed', { params: { user_id: userId } });
      setItems(response.data.map((item) => ({ ...item, processed_image_url: resolveMediaUrl(item.processed_image_url) })));
      setStatusMessage(`Loaded ${response.data.length} completed items.`);
    } catch (error) {
      console.error(error);
      setStatusMessage('Failed to load wardrobe. Confirm the backend and user ID.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      {/* The list is the only scroll container: nesting it in a ScrollView disables virtualization. */}
      <FlatList
        data={loading ? [] : items}
        keyExtractor={(item) => item.item_id}
        numColumns={2}
        columnWrapperStyle={styles.row}
        contentContainerStyle={styles.content}
        renderItem={({ item }) => <WardrobeCard item={item} onPress={() => setSelectedItem(item)} />}
        ListHeaderComponent={
          <>
            <Text style={styles.title}>Digital Wardrobe</Text>
            <Text style={styles.subtitle}>Tap an item to edit it, retake its photo or delete it.</Text>
            <View style={styles.buttonRow}>
              <Button title="Add item" onPress={() => navigation.navigate('Ingestion')} />
              <Button title="Refresh Closet" onPress={fetchItems} disabled={loading} />
            </View>
            <Text style={styles.statusText}>{statusMessage}</Text>
            {loading ? <ActivityIndicator style={styles.spinner} /> : null}
          </>
        }
      />
      {selectedItem ? (
        <ItemDetailModal
          item={selectedItem}
          userId={userId}
          onClose={(changed) => {
            setSelectedItem(null);
            if (changed) {
              fetchItems();
            }
          }}
        />
      ) : null}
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
  buttonRow: {
    flexDirection: 'row',
    gap: 12,
  },
  statusText: {
    marginVertical: 12,
    color: '#333',
  },
  spinner: {
    marginVertical: 16,
  },
  row: {
    justifyContent: 'space-between',
  },
});
