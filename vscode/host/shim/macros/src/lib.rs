//! The `tauri` macros the shell uses, for the VS Code host: `#[command]` keeps the function and
//! adds a dispatcher `__cmd__<name>` that takes the JSON `args` object of an invoke;
//! `generate_handler!` collects the dispatchers by command name; `generate_context!` is a token.

use proc_macro::TokenStream;
use quote::{format_ident, quote};
use syn::punctuated::Punctuated;
use syn::{
    FnArg, GenericArgument, ItemFn, Pat, Path, PathArguments, ReturnType, Token, Type,
    parse_macro_input,
};

/// `session_id` -> `sessionId` (Tauri's default argument naming).
fn camel(name: &str) -> String {
    let name = name.trim_start_matches("r#");
    let mut out = String::new();
    let mut upper = false;
    for c in name.chars() {
        if c == '_' {
            upper = !out.is_empty();
        } else if upper {
            out.extend(c.to_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}

fn last_segment(ty: &Type) -> Option<&syn::PathSegment> {
    match ty {
        Type::Path(p) => p.path.segments.last(),
        _ => None,
    }
}

/// The `T` of `State<'_, T>`.
fn state_type(ty: &Type) -> Option<Type> {
    let segment = last_segment(ty)?;
    if segment.ident != "State" {
        return None;
    }
    let PathArguments::AngleBracketed(args) = &segment.arguments else {
        return None;
    };
    args.args.iter().find_map(|a| match a {
        GenericArgument::Type(t) => Some(t.clone()),
        _ => None,
    })
}

#[proc_macro_attribute]
pub fn command(_attr: TokenStream, item: TokenStream) -> TokenStream {
    let function = parse_macro_input!(item as ItemFn);
    let name = function.sig.ident.clone();
    let name_text = name.to_string();
    let dispatcher = format_ident!("__cmd__{}", name);
    let is_async = function.sig.asyncness.is_some();

    let mut setup = Vec::new();
    let mut call_args = Vec::new();
    for (index, input) in function.sig.inputs.iter().enumerate() {
        let FnArg::Typed(typed) = input else {
            return syn::Error::new_spanned(input, "a command takes no `self`")
                .to_compile_error()
                .into();
        };
        let Pat::Ident(pat) = &*typed.pat else {
            return syn::Error::new_spanned(&typed.pat, "a command parameter is a plain name")
                .to_compile_error()
                .into();
        };
        let var = format_ident!("__arg{}", index);
        let ty = &typed.ty;
        let key = camel(&pat.ident.to_string());
        if let Some(state) = state_type(ty) {
            setup.push(quote! {
                let #var = ::tauri::Manager::state::<#state>(&__handle);
            });
        } else if last_segment(ty).is_some_and(|s| s.ident == "AppHandle") {
            setup.push(quote! { let #var = __handle.clone(); });
        } else {
            setup.push(quote! {
                let #var: #ty = match ::tauri::__private::argument(#name_text, &__args, #key) {
                    ::std::result::Result::Ok(value) => value,
                    ::std::result::Result::Err(error) => {
                        return ::std::boxed::Box::pin(async move {
                            ::std::result::Result::Err(error)
                        });
                    }
                };
            });
        }
        call_args.push(var);
    }

    let returns_result = match &function.sig.output {
        ReturnType::Default => false,
        ReturnType::Type(_, ty) => {
            last_segment(ty).is_some_and(|s| s.ident == "Result" || s.ident == "Answer")
        }
    };
    let finish = if returns_result {
        quote! { ::tauri::__private::finish_result }
    } else {
        quote! { ::tauri::__private::finish_value }
    };
    let body = if is_async {
        quote! {
            ::std::boxed::Box::pin(async move {
                #finish(#name(#(#call_args),*).await)
            })
        }
    } else {
        // A plain function may block (some call `block_on`): never on a runtime worker.
        quote! {
            ::std::boxed::Box::pin(async move {
                match ::tauri::async_runtime::spawn_blocking(move || #name(#(#call_args),*)).await {
                    ::std::result::Result::Ok(answer) => #finish(answer),
                    ::std::result::Result::Err(_) => ::std::result::Result::Err(
                        ::tauri::__private::Value::String("the command panicked".to_string()),
                    ),
                }
            })
        }
    };

    quote! {
        #function

        #[doc(hidden)]
        #[allow(non_snake_case, unused_variables)]
        pub(crate) fn #dispatcher(
            __handle: ::tauri::AppHandle,
            __args: ::tauri::__private::Value,
        ) -> ::tauri::__private::DispatchFuture {
            #(#setup)*
            #body
        }
    }
    .into()
}

#[proc_macro]
pub fn generate_handler(input: TokenStream) -> TokenStream {
    let paths = parse_macro_input!(input with Punctuated::<Path, Token![,]>::parse_terminated);
    let entries = paths.iter().map(|path| {
        let last = path.segments.last().expect("a command path").ident.clone();
        let name = last.to_string();
        let mut dispatcher = path.clone();
        dispatcher.segments.last_mut().unwrap().ident = format_ident!("__cmd__{}", last);
        quote! { (#name, #dispatcher as ::tauri::__private::Dispatcher) }
    });
    quote! { ::std::vec![#(#entries),*] }.into()
}

#[proc_macro]
pub fn generate_context(_input: TokenStream) -> TokenStream {
    quote! { ::tauri::Context::new() }.into()
}
