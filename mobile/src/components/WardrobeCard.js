import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

export default function WardrobeCard({ item, onPress }) {
  const Container = onPress ? Pressable : View;
  return (
    <Container style={styles.card} onPress={onPress}>
      <Image source={{ uri: item.processed_image_url }} style={styles.image} />
      {/* Stylist results carry only an id and image, so there's nothing to label. */}
      {item.category || item.primary_color ? (
        <View style={styles.body}>
          <Text style={styles.category}>{item.category || 'Unknown'}</Text>
          <Text style={styles.meta}>Color: {item.primary_color || 'N/A'}</Text>
        </View>
      ) : null}
    </Container>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '48%',
    marginBottom: 16,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#fff',
    borderColor: '#eee',
    borderWidth: 1,
  },
  image: {
    width: '100%',
    height: 140,
  },
  body: {
    padding: 10,
  },
  category: {
    fontWeight: '700',
    marginBottom: 4,
  },
  meta: {
    color: '#555',
  },
});
