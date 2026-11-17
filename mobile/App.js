import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import { Platform, StatusBar as RNStatusBar, StyleSheet, View } from 'react-native';
import { BottomNavBar, GroupsIcon, MapIcon } from './src/components';
import { GroupDetailScreen } from './src/screens/GroupDetailScreen';
import { MapsScreen } from './src/screens/MapsScreen';
import { colors } from './src/theme/colors';

const NAV_ITEMS = [
  {
    key: 'maps',
    label: 'Maps',
    renderIcon: (color) => <MapIcon size={22} color={color} />,
  },
  {
    key: 'groups',
    label: 'Groups',
    renderIcon: (color) => <GroupsIcon size={22} color={color} />,
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState('groups');
  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight ?? 0 : 44;
  const bottomInset = Platform.OS === 'ios' ? 20 : 0;

  return (
    <View style={[styles.container, { paddingTop: topInset }]}>
      <StatusBar style="light" />
      <View style={styles.content}>
        {activeTab === 'maps' ? (
          <MapsScreen onBackToGroups={() => setActiveTab('groups')} />
        ) : (
          <GroupDetailScreen onBack={() => {}} />
        )}
      </View>
      <BottomNavBar
        items={NAV_ITEMS}
        activeKey={activeTab}
        onSelect={setActiveTab}
        bottomInset={bottomInset}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.surface,
  },
  content: {
    flex: 1,
  },
});
