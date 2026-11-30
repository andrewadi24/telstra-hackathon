import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { View } from 'react-native';
import { colors } from '../theme/colors';

export function BackArrowIcon({ size = 22, color = colors.textPrimary }) {
  return <MaterialIcons name="arrow-back" size={size} color={color} accessible={false} />;
}

export function CheckCircleIcon({ size = 20, color = colors.ok }) {
  return <MaterialIcons name="check-circle" size={size} color={color} accessible={false} />;
}

export function AlertTriangleIcon({ size = 20, color = colors.white }) {
  return <MaterialIcons name="warning" size={size} color={color} accessible={false} />;
}

export function OffRouteIcon({ size = 14, color = colors.white }) {
  return <MaterialIcons name="wrong-location" size={size} color={color} accessible={false} />;
}

export function NoSignalIcon({ size = 14, color = colors.white }) {
  return <MaterialIcons name="signal-cellular-off" size={size} color={color} accessible={false} />;
}

export function MapIcon({ size = 22, color = colors.textSecondary }) {
  return <MaterialCommunityIcons name="map-outline" size={size} color={color} accessible={false} />;
}

export function GroupsIcon({ size = 22, color = colors.textPrimary }) {
  return <MaterialIcons name="groups" size={size} color={color} accessible={false} />;
}

export function SignalBarsIcon({
  size = 16,
  strength = 4,
  activeColor = colors.ok,
  inactiveColor = '#4D5550',
}) {
  const barWidth = Math.max(2, Math.round(size * 0.16));
  const gap = Math.max(1.5, Math.round(size * 0.08));
  const heights = [0.32, 0.52, 0.74, 0.96];

  return (
    <View
      style={{
        width: size,
        height: size,
        flexDirection: 'row',
        alignItems: 'flex-end',
        justifyContent: 'center',
        gap,
      }}
      accessible={false}
    >
      {heights.map((ratio, index) => (
        <View
          key={index}
          style={{
            width: barWidth,
            height: Math.max(3, Math.round(size * ratio)),
            borderRadius: barWidth / 2,
            backgroundColor: index < strength ? activeColor : inactiveColor,
          }}
        />
      ))}
    </View>
  );
}
