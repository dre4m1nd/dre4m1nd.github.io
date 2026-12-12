import { greet, aliasValue } from '@/greet.js';
import smallAsset from './assets/small.svg';
import bigAsset from './assets/big.svg';
import { vendorValue } from '../vendor/vendor.js';
import './style.css';

const app = document.querySelector('#app');

// 这些值分别来自 define、import.meta.env 和普通模块
app.textContent = [
  greet('Vite'),
  aliasValue,
  __BUILD_CHANNEL__,
  import.meta.env.VITE_APP_NAME,
  vendorValue,
  smallAsset,
  bigAsset,
].join(' | ');
