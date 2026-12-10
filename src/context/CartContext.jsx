// src/context/CartContext.jsx
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from './AuthContext';
import api from '../lib/api';

const CartCtx = createContext(null);

export function extractCartProductId(item) {
  const rawId = String(item?.productId || item?._id || item?.id || '');
  const baseId = rawId.includes('::') ? rawId.split('::')[0] : rawId;
  const mergedMatch = /^merged-(?:[^-]+)-(.+)$/i.exec(baseId);
  return String((mergedMatch && mergedMatch[1]) || baseId || '');
}

const formatItemLabel = (item) => {
  const name = item?.name || item?.nombre || 'Producto';
  const attrs = item?.attributes || item?.atributos;
  if (!attrs || typeof attrs !== 'object' || Object.keys(attrs).length === 0) return name;
  const attrsText = Object.entries(attrs)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
    .join(' · ');
  return `${name} (${attrsText})`;
};

export function CartProvider({ children }) {
  const { token, user, loading } = useAuth();
  const [cartItems, setCartItems] = useState(() => {
    try { return JSON.parse(localStorage.getItem('cart_items') || '[]'); } catch { return []; }
  });
  const [cartNotice, setCartNotice] = useState(null);
  const [syncingCart, setSyncingCart] = useState(false);
  const [cartSyncAlerts, setCartSyncAlerts] = useState({ removed: [], priceUpdated: [] });

  const userKey = user?.id || user?._id || user?.pk || null;
  const cartItemsRef = useRef(cartItems);
  cartItemsRef.current = cartItems;
  const syncPromiseRef = useRef(null);
  const lastInitialSyncKeyRef = useRef(null);

  const persist = useCallback((items) => {
    cartItemsRef.current = items;
    setCartItems(items);
    localStorage.setItem('cart_items', JSON.stringify(items));
    if (userKey) localStorage.setItem(`cart_items_${userKey}`, JSON.stringify(items));
  }, [userKey]);

  const clearCartSyncAlerts = useCallback(() => {
    setCartSyncAlerts({ removed: [], priceUpdated: [] });
  }, []);

  const syncCart = useCallback(async () => {
    if (syncPromiseRef.current) return syncPromiseRef.current;

    const currentItems = Array.isArray(cartItemsRef.current) ? cartItemsRef.current : [];
    if (currentItems.length === 0) {
      return { items: [], removed: [], priceUpdated: [], hasChanges: false };
    }

    const run = (async () => {
      setSyncingCart(true);
      try {
        const snapshot = currentItems.map((it) => ({
          id: String(it.id ?? it._id ?? ''),
          productId: extractCartProductId(it),
          name: it.nombre || it.name || 'Producto',
          price: Number(it.precio ?? it.price ?? 0),
          qty: Math.max(1, Number(it.cantidad ?? it.qty ?? 1) || 1),
          attributes: it.atributos || it.attributes || {},
        }));

        const data = await api.cart.validate(snapshot, token);
        const validList = Array.isArray(data?.items) ? data.items : [];
        const removedList = Array.isArray(data?.removed) ? data.removed : [];

        const sentIds = new Set(snapshot.map((s) => String(s.id)));
        const validById = new Map(validList.map((v) => [String(v.id), v]));
        const removedById = new Map(removedList.map((r) => [String(r.id), r]));

        const latestItems = Array.isArray(cartItemsRef.current) ? cartItemsRef.current : [];
        let changed = false;
        const priceUpdatedList = [];
        const nextItems = [];

        for (const item of latestItems) {
          const itemKey = String(item.id ?? item._id ?? '');
          if (!sentIds.has(itemKey)) {
            nextItems.push(item);
            continue;
          }
          if (removedById.has(itemKey)) {
            changed = true;
            continue;
          }
          const serverItem = validById.get(itemKey);
          if (!serverItem) {
            nextItems.push(item);
            continue;
          }

          const oldPrice = Number(item.precio ?? item.price ?? 0);
          const newPrice = Number(serverItem.price ?? oldPrice);
          const nextName = serverItem.name || item.nombre || item.name || 'Producto';
          const nextImage = serverItem.imageUrl || item.imagen || '';
          const nextProductId = String(serverItem.productId || item.productId || extractCartProductId(item));

          if (
            Math.abs(oldPrice - newPrice) > 0.009 ||
            nextName !== (item.nombre || '') ||
            nextImage !== (item.imagen || '') ||
            nextProductId !== String(item.productId || '')
          ) {
            changed = true;
          }

          if (Math.abs(oldPrice - newPrice) > 0.009) {
            priceUpdatedList.push({
              id: itemKey,
              name: formatItemLabel({ name: nextName, attributes: item.atributos || item.attributes }),
              oldPrice,
              newPrice,
            });
          }

          nextItems.push({
            ...item,
            productId: nextProductId,
            nombre: nextName,
            precio: newPrice,
            imagen: nextImage,
          });
        }

        if (changed) {
          persist(nextItems);
        }

        if (removedList.length > 0 || priceUpdatedList.length > 0) {
          setCartSyncAlerts((prev) => ({
            removed: removedList.length > 0
              ? removedList.map((r) => ({ ...r, displayName: formatItemLabel(r) }))
              : prev.removed,
            priceUpdated: priceUpdatedList.length > 0 ? priceUpdatedList : prev.priceUpdated,
          }));
        }

        if (removedList.length > 0) {
          const names = removedList.map((r) => formatItemLabel(r)).join(', ');
          setCartNotice({
            id: Date.now(),
            tone: 'danger',
            title: 'Producto sin stock',
            productName: removedList.length === 1 ? formatItemLabel(removedList[0]) : `${removedList.length} productos quitados`,
            message: `Se quitó del carrito por falta de stock: ${names}.`,
          });
        } else if (priceUpdatedList.length > 0) {
          setCartNotice({
            id: Date.now(),
            tone: 'success',
            title: 'Precios actualizados',
            productName: priceUpdatedList.length === 1 ? priceUpdatedList[0].name : `${priceUpdatedList.length} productos actualizados`,
            message: 'Actualizamos los precios del carrito al valor vigente.',
          });
        }

        return {
          items: nextItems,
          removed: removedList,
          priceUpdated: priceUpdatedList,
          hasChanges: changed,
        };
      } catch {
        return {
          items: cartItemsRef.current,
          removed: [],
          priceUpdated: [],
          hasChanges: false,
        };
      } finally {
        setSyncingCart(false);
        syncPromiseRef.current = null;
      }
    })();

    syncPromiseRef.current = run;
    return run;
  }, [persist, token]);

  const removeOutOfStockItems = useCallback((outOfStockItems = []) => {
    if (!Array.isArray(outOfStockItems) || outOfStockItems.length === 0) return;
    const latest = Array.isArray(cartItemsRef.current) ? cartItemsRef.current : [];
    const targetPairs = outOfStockItems.map((o) => ({
      productId: String(o.productId || ''),
      attrsJson: JSON.stringify(o.attributes || {}),
    }));
    const filtered = latest.filter((it) => {
      const pid = extractCartProductId(it);
      const attrsJson = JSON.stringify(it.atributos || it.attributes || {});
      return !targetPairs.some((t) => t.productId === pid && (t.attrsJson === '{}' || t.attrsJson === attrsJson));
    });
    if (filtered.length !== latest.length) {
      persist(filtered);
    }
    setCartSyncAlerts((prev) => ({
      ...prev,
      removed: outOfStockItems.map((r) => ({ ...r, displayName: formatItemLabel(r) })),
    }));
  }, [persist]);

  // Cuando el usuario cambia, cargamos su carrito guardado; si no hay usuario, vaciamos el carrito visible.
  useEffect(() => {
    if (userKey) {
      let loaded = [];
      let foundStored = false;
      try {
        const stored = localStorage.getItem(`cart_items_${userKey}`);
        if (stored) {
          loaded = JSON.parse(stored);
          foundStored = true;
        }
      } catch { /* ignore */ }
      if (!foundStored) {
        try {
          const fallback = localStorage.getItem('cart_items');
          loaded = fallback ? JSON.parse(fallback) : [];
        } catch {
          loaded = [];
        }
      }
      cartItemsRef.current = Array.isArray(loaded) ? loaded : [];
      setCartItems(cartItemsRef.current);

      const syncSessionKey = `${userKey}::${Boolean(token)}`;
      if (cartItemsRef.current.length > 0 && lastInitialSyncKeyRef.current !== syncSessionKey) {
        lastInitialSyncKeyRef.current = syncSessionKey;
        syncCart();
      }
    } else if (!token && !loading) {
      lastInitialSyncKeyRef.current = null;
      cartItemsRef.current = [];
      setCartItems([]);
      localStorage.setItem('cart_items', '[]');
    }
  }, [userKey, token, loading, syncCart]);

  const findIndex = (id) => cartItems.findIndex(i => String(i.id || i._id) === String(id));

  const buildAttributesKey = (attrs = {}) => {
    const entries = Object.entries(attrs || {})
      .map(([k, v]) => {
        const val = Array.isArray(v) ? v.join(',') : v;
        return `${k}:${val}`;
      })
      .sort();
    return entries.join('|');
  };

  const canBuy = !loading;

  const addToCart = (product, qty = 1, attributes = {}) => {
    const cantidad = Math.max(1, Number(qty) || 1);
    const resolvedProductId =
      product.productId ||
      product.sourceProductId ||
      product.realProductId ||
      product._realProductId ||
      product.id ||
      product._id;
    const baseId = product.id || product._id || `${product.categoria}-${product.nombre}`;
    const attrsKey = buildAttributesKey(attributes);
    const id = attrsKey ? `${baseId}::${attrsKey}` : baseId;
    const idx = findIndex(id);
    if (idx >= 0) {
      const copy = [...cartItems];
      copy[idx] = {
        ...copy[idx],
        precio: Number(product.precio ?? product.price ?? copy[idx].precio ?? 0),
        cantidad: (copy[idx].cantidad || 1) + cantidad,
      };
      persist(copy);
    } else {
      persist([...cartItems, {
        id,
        productId: String(resolvedProductId || baseId),
        nombre: product.nombre || product.name || 'Producto',
        precio: Number(product.precio ?? product.price ?? 0),
        imagen: product.imagen || '',
        cantidad,
        atributos: attributes
      }]);
    }
    setCartNotice({
      id: Date.now(),
      tone: 'success',
      title: 'Agregado al carrito',
      productName: product.nombre || product.name || 'Producto',
      message: 'El producto se cargo satisfactoriamente.',
    });
  };

  const dismissCartNotice = () => setCartNotice(null);

  const removeFromCart = (id) => {
    const removedItem = cartItems.find(it => String(it.id) === String(id));
    persist(cartItems.filter(it => String(it.id) !== String(id)));
    if (removedItem) {
      setCartNotice({
        id: Date.now(),
        tone: 'danger',
        title: 'Eliminado del carrito',
        productName: removedItem.nombre || 'Producto',
        message: 'El producto se elimino satisfactoriamente.',
      });
    }
  };

  const clearCart = () => {
    clearCartSyncAlerts();
    persist([]);
  };

  const updateQuantity = (id, cantidad) => {
    const idx = findIndex(id);
    if (idx < 0) return;
    const qty = Math.max(1, Number(cantidad) || 1);
    const copy = [...cartItems];
    copy[idx] = { ...copy[idx], cantidad: qty };
    persist(copy);
  };

  const increaseQuantity = (id) => updateQuantity(id, (cartItems[findIndex(id)]?.cantidad || 1) + 1);

  const decreaseQuantity = (id) => updateQuantity(id, Math.max(1, (cartItems[findIndex(id)]?.cantidad || 1) - 1));

  const setQuantity = (id, qty) => updateQuantity(id, qty);

  const getTotalItems = () =>
    cartItems.reduce((acc, it) => acc + (it.cantidad || 1), 0);

  const getTotalPrice = () =>
    cartItems.reduce((acc, it) => acc + Number(it.precio ?? it.price ?? 0) * (it.cantidad || 1), 0);

  const value = useMemo(() => ({
    cartItems,
    addToCart,
    removeFromCart,
    clearCart,
    updateQuantity,
    increaseQuantity,
    decreaseQuantity,
    setQuantity,
    getTotalItems,
    getTotalPrice,
    canBuy,
    cartNotice,
    dismissCartNotice,
    syncCart,
    syncingCart,
    cartSyncAlerts,
    clearCartSyncAlerts,
    removeOutOfStockItems,
  }), [cartItems, canBuy, cartNotice, syncCart, syncingCart, cartSyncAlerts, clearCartSyncAlerts, removeOutOfStockItems]);

  return <CartCtx.Provider value={value}>{children}</CartCtx.Provider>;
}

export function useCart() {
  const ctx = useContext(CartCtx);
  if (!ctx) throw new Error('useCart debe usarse dentro de <CartProvider>');
  return ctx;
}
