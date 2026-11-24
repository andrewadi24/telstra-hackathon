import { requireNativeModule } from 'expo';

/**
 * Events: onChange({ value: string })
 * Functions: hello(): string, setValueAsync(value: string): Promise<void>
 */
export default requireNativeModule('Telephony');
