import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { BackHandler, Platform, StatusBar as RNStatusBar, StyleSheet, View } from 'react-native';
import { BottomNavBar, GroupsIcon, MapIcon } from './src/components';
import { GroupDetailScreen } from './src/screens/GroupDetailScreen';
import { GroupListScreen } from './src/screens/GroupListScreen';
import { MapsScreen } from './src/screens/MapsScreen';
import { colors } from './src/theme/colors';
import { useTrip } from './src/useTrip';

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
  const trip = useTrip();
  const [activeTab, setActiveTab] = useState('groups');
  const [showMembers, setShowMembers] = useState(true);
  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight ?? 0 : 44;
  const bottomInset = Platform.OS === 'ios' ? 20 : 0;

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (activeTab === 'maps') {
        setActiveTab('groups');
      } else if (showMembers) {
        setShowMembers(false);
      } else {
        return false;
      }
      return true;
    });
    return () => subscription.remove();
  }, [activeTab, showMembers]);

  function selectTab(tab) {
    if (tab === 'groups') setShowMembers(false);
    setActiveTab(tab);
  }

  return (
    <View style={[styles.container, { paddingTop: topInset }]}>
      <StatusBar style="light" />
      <View style={styles.content}>
        {activeTab === 'maps' ? (
          <MapsScreen onBackToGroups={() => setActiveTab('groups')} />
        ) : showMembers ? (
          <GroupDetailScreen {...trip} onBack={() => setShowMembers(false)} />
        ) : (
          <GroupListScreen
            groupName={trip.groupName}
            memberCount={trip.groupName ? trip.members.length : undefined}
            onOpenGroup={() => setShowMembers(true)}
          />
        )}
      </View>
      <BottomNavBar
        items={NAV_ITEMS}
        activeKey={activeTab}
        onSelect={selectTab}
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
