use std::mem::MaybeUninit;
use std::ptr;

use objc2_core_foundation::{
    CFArray, CFAttributedString, CFBoolean, CFData, CFDate, CFDictionary, CFGetTypeID, CFNull,
    CFNumber, CFRange, CFRetained, CFString, CFType, CFURL, CGPoint, CGRect, CGSize,
};
use pyo3::IntoPyObjectExt;
use pyo3::exceptions::{PyNotImplementedError, PyRuntimeError, PyTypeError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyBool, PyBytes, PyDict, PyFloat, PyInt, PyList, PyString, PyTuple};

use super::ffi::*;
use super::{AxElement, array, string};

/// # Safety
/// `Self` must have the C layout assigned to `TAG` by AXValue.h.
/// Both AXValueCreate and AXValueGetValue infer the buffer size from this tag.
unsafe trait Payload: Sized {
    const TAG: u32;

    fn unpack(value: &CFType) -> PyResult<Self> {
        let mut result = MaybeUninit::<Self>::uninit();
        if unsafe { AXValueGetValue(value, Self::TAG, result.as_mut_ptr().cast()) } == 0 {
            return Err(PyRuntimeError::new_err("could not decode AXValue"));
        }
        Ok(unsafe { result.assume_init() })
    }

    fn pack(self) -> PyResult<CFRetained<CFType>> {
        unsafe { owned(AXValueCreate(Self::TAG, ptr::from_ref(&self).cast())) }
    }
}

unsafe impl Payload for CGPoint {
    const TAG: u32 = 1;
}
unsafe impl Payload for CGSize {
    const TAG: u32 = 2;
}
unsafe impl Payload for CGRect {
    const TAG: u32 = 3;
}
unsafe impl Payload for CFRange {
    const TAG: u32 = 4;
}
unsafe impl Payload for i32 {
    const TAG: u32 = 5;
}

fn decode_ax(py: Python<'_>, value: &CFType) -> PyResult<Py<PyAny>> {
    match unsafe { AXValueGetType(value) } {
        CGPoint::TAG => {
            let p = CGPoint::unpack(value)?;
            (p.x, p.y).into_py_any(py)
        }
        CGSize::TAG => {
            let s = CGSize::unpack(value)?;
            (s.width, s.height).into_py_any(py)
        }
        CGRect::TAG => {
            let r = CGRect::unpack(value)?;
            (r.origin.x, r.origin.y, r.size.width, r.size.height).into_py_any(py)
        }
        CFRange::TAG => {
            let r = CFRange::unpack(value)?;
            (r.location, r.length).into_py_any(py)
        }
        i32::TAG => {
            check(i32::unpack(value)?, "AXValue")?;
            Ok(py.None())
        }
        tag => Err(PyNotImplementedError::new_err(format!(
            "unsupported AXValue type {tag}"
        ))),
    }
}

pub(super) fn decode(
    py: Python<'_>,
    value: CFRetained<CFType>,
    depth: usize,
) -> PyResult<Py<PyAny>> {
    if depth > 16 {
        return Err(PyValueError::new_err("AX value nesting exceeds 16"));
    }
    let id = CFGetTypeID(Some(&value));
    if id == unsafe { AXUIElementGetTypeID() } {
        AxElement::new(value)?.into_py_any(py)
    } else if id == unsafe { AXValueGetTypeID() } {
        decode_ax(py, &value)
    } else if let Some(s) = value.downcast_ref::<CFString>() {
        s.to_string().into_py_any(py)
    } else if let Some(b) = value.downcast_ref::<CFBoolean>() {
        b.as_bool().into_py_any(py)
    } else if let Some(n) = value.downcast_ref::<CFNumber>() {
        let invalid = || PyValueError::new_err("unrepresentable CFNumber");
        if n.is_float_type() {
            n.as_f64().ok_or_else(invalid)?.into_py_any(py)
        } else {
            n.as_i64().ok_or_else(invalid)?.into_py_any(py)
        }
    } else if value.downcast_ref::<CFArray>().is_some() {
        let out = PyList::empty(py);
        for item in array(&value)?.iter() {
            out.append(decode(py, item, depth + 1)?)?;
        }
        Ok(out.into_any().unbind())
    } else if let Some(dict) = value.downcast_ref::<CFDictionary>() {
        let out = PyDict::new(py);
        // Dictionaries transported by AX contain CF objects.
        let (keys, values) = unsafe { dict.cast_unchecked::<CFType, CFType>() }.to_vecs();
        for (k, v) in keys.into_iter().zip(values) {
            out.set_item(string(&k)?, decode(py, v, depth + 1)?)?;
        }
        Ok(out.into_any().unbind())
    } else if let Some(url) = value.downcast_ref::<CFURL>() {
        url.string().to_string().into_py_any(py)
    } else if let Some(text) = value.downcast_ref::<CFAttributedString>() {
        text.string().map(|s| s.to_string()).into_py_any(py)
    } else if let Some(data) = value.downcast_ref::<CFData>() {
        PyBytes::new(py, &data.to_vec()).into_py_any(py)
    } else if let Some(date) = value.downcast_ref::<CFDate>() {
        (date.absolute_time() + unsafe { objc2_core_foundation::kCFAbsoluteTimeIntervalSince1970 })
            .into_py_any(py)
    } else if value.downcast_ref::<CFNull>().is_some() {
        Ok(py.None())
    } else {
        Err(PyNotImplementedError::new_err(format!(
            "unsupported AX CFTypeID {id}"
        )))
    }
}

fn tuple(name: &str, value: &Bound<'_, PyAny>) -> PyResult<CFRetained<CFType>> {
    let finite = |v: f64| {
        v.is_finite()
            .then_some(v)
            .ok_or_else(|| PyValueError::new_err("expected finite AX geometry"))
    };
    match name {
        "AXPosition" => {
            let (x, y) = value.extract()?;
            CGPoint::new(finite(x)?, finite(y)?).pack()
        }
        "AXSize" => {
            let (w, h) = value.extract()?;
            CGSize::new(finite(w)?, finite(h)?).pack()
        }
        "AXFrame" | "AXBounds" => {
            let (x, y, w, h) = value.extract()?;
            CGRect::new(
                CGPoint::new(finite(x)?, finite(y)?),
                CGSize::new(finite(w)?, finite(h)?),
            )
            .pack()
        }
        _ if name.ends_with("Range") || name.ends_with("Ranges") => {
            let (location, length) = value.extract()?;
            CFRange::new(location, length).pack()
        }
        _ => Err(PyTypeError::new_err(format!(
            "unknown AX tuple layout for {name}"
        ))),
    }
}

pub(super) fn encode(
    name: &str,
    value: &Bound<'_, PyAny>,
    depth: usize,
) -> PyResult<CFRetained<CFType>> {
    if depth > 16 {
        return Err(PyValueError::new_err("AX value nesting exceeds 16"));
    }
    if value.is_instance_of::<PyBool>() {
        Ok(CFBoolean::new(value.extract()?).into())
    } else if value.is_instance_of::<PyInt>() {
        Ok(CFNumber::new_i64(value.extract()?).into())
    } else if value.is_instance_of::<PyFloat>() {
        Ok(CFNumber::new_f64(value.extract()?).into())
    } else if value.is_instance_of::<PyString>() {
        Ok(CFString::from_str(&value.extract::<String>()?).into())
    } else if let Ok(data) = value.cast::<PyBytes>() {
        Ok(CFData::from_bytes(data.as_bytes()).into())
    } else if let Ok(element) = value.cast::<AxElement>() {
        Ok(element.try_borrow()?.object.clone())
    } else if value.is_instance_of::<PyTuple>() {
        tuple(name, value)
    } else if let Ok(items) = value.cast::<PyList>() {
        let values = items
            .iter()
            .map(|item| encode(name, &item, depth + 1))
            .collect::<PyResult<Vec<_>>>()?;
        Ok(CFArray::from_retained_objects(&values).as_opaque().into())
    } else {
        Err(PyTypeError::new_err(format!(
            "unsupported Python value for {name}"
        )))
    }
}
