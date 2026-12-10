import { Alert } from 'react-bootstrap';
import { useCart } from '../context/CartContext';

export default function CartSyncAlerts({ className = 'mb-3' }) {
  const { cartSyncAlerts, clearCartSyncAlerts } = useCart();
  const removed = cartSyncAlerts?.removed || [];
  const priceUpdated = cartSyncAlerts?.priceUpdated || [];

  if (removed.length === 0 && priceUpdated.length === 0) return null;

  return (
    <div className={className}>
      {removed.length > 0 && (
        <Alert variant="warning" dismissible onClose={clearCartSyncAlerts} className="small mb-2">
          <strong>Productos retirados por falta de stock:</strong>{' '}
          {removed.map((item) => item.displayName || item.name).join(', ')}.
        </Alert>
      )}
      {priceUpdated.length > 0 && (
        <Alert variant="info" dismissible onClose={clearCartSyncAlerts} className="small mb-0">
          <strong>Precios actualizados:</strong> Se actualizaron los valores de tu carrito al precio vigente del catálogo.
        </Alert>
      )}
    </div>
  );
}
